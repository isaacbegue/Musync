package com.musync.desktop

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.AudioProcessor.UnhandledAudioFormatException
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.*

data class MusyncDspSettings(val enabled: Boolean = false, val bands: List<Double> = List(5) { 0.0 },
    val normalize: Boolean = false, val boost: Boolean = false,
    val normalizationIntensity: Double = 100.0, val quietGainDb: Double = 10.0, val loudReductionDb: Double = 12.0)

object NativeAudioState {
    @Volatile var settings = MusyncDspSettings()
    @Volatile var spectrum: List<Int> = List(128) { 0 }
}

/** Streaming RMS normalization (not offline loudness tagging), EQ, and final
 * sample guard. Processing stays on Media3's audio thread while the UI sleeps. */
@UnstableApi
class MusyncAudioProcessor : BaseAudioProcessor() {
    private var applied = MusyncDspSettings()
    private var channels = 2
    private var rate = 44100
    private var filters = arrayOf<Array<Biquad>>()
    private var power = 0.016
    private var gain = 1.0
    private var sampleClock = 0
    private val samples = DoubleArray(256)
    private var sampleCursor = 0

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT) throw UnhandledAudioFormatException(inputAudioFormat)
        channels = inputAudioFormat.channelCount
        rate = inputAudioFormat.sampleRate
        configureFilters(NativeAudioState.settings)
        return inputAudioFormat
    }

    private fun configureFilters(settings: MusyncDspSettings) {
        applied = settings
        filters = Array(channels) { Array(5) { band ->
            Biquad(doubleArrayOf(60.0, 250.0, 1000.0, 4000.0, 12000.0)[band].coerceAtMost(rate * 0.45),
                rate.toDouble(), if (settings.enabled) settings.bands.getOrElse(band) { 0.0 }.coerceIn(-12.0, 12.0) else 0.0)
        } }
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val settings = NativeAudioState.settings
        if (settings != applied) configureFilters(settings)
        val output = replaceOutputBuffer(inputBuffer.remaining())
        val rmsDecay = exp(-1.0 / (rate * 0.30))
        val gainDecay = exp(-1.0 / (rate * 0.05))
        val frame = DoubleArray(channels)
        while (inputBuffer.remaining() >= channels * 2) {
            for (channel in 0 until channels) frame[channel] = inputBuffer.short.toDouble() / 32768.0
            val framePower = frame.sumOf { it * it } / channels
            power = rmsDecay * power + (1.0 - rmsDecay) * framePower
            val target = if (settings.normalize && power > 0.000001) normalizationGain(sqrt(power), settings) else 1.0
            gain = gainDecay * gain + (1.0 - gainDecay) * target
            val boost = if (!settings.boost) 1.0 else if (settings.normalize) 1.12 else 1.6
            var mono = 0.0
            for (channel in 0 until channels) {
                var value = frame[channel]
                for (filter in filters[channel]) value = filter.process(value)
                value = safeSample(value * (if (settings.normalize) gain else 1.0) * boost)
                mono += value / channels
                output.putShort((value * 32767.0).roundToInt().toShort())
            }
            samples[sampleCursor] = mono
            sampleCursor = (sampleCursor + 1) % samples.size
            if (++sampleClock >= rate / 12) {
                sampleClock = 0
                NativeAudioState.spectrum = spectrum(samples, sampleCursor)
            }
        }
        // Decoder PCM frames are aligned; never emit unwritten padding.
        inputBuffer.position(inputBuffer.limit())
        output.flip()
    }

    override fun onFlush() {
        power = 0.016; gain = 1.0; sampleClock = 0; sampleCursor = 0
        samples.fill(0.0)
        NativeAudioState.spectrum = List(128) { 0 }
        configureFilters(NativeAudioState.settings)
    }

    companion object {
        fun normalizationGain(rms: Double, settings: MusyncDspSettings): Double {
            fun bounded(value: Double, max: Double, fallback: Double) = if (value.isFinite()) value.coerceIn(0.0, max) else fallback
            if (!rms.isFinite() || rms <= 0.001) return 1.0
            val db = (20 * log10(0.1259 / rms)).coerceIn(
                -bounded(settings.loudReductionDb, 24.0, 12.0), bounded(settings.quietGainDb, 18.0, 10.0))
            return 10.0.pow(db * bounded(settings.normalizationIntensity, 100.0, 100.0) / 100 / 20)
        }

        fun safeSample(value: Double): Double {
            if (!value.isFinite()) return 0.0
            val level = abs(value)
            return if (level <= 0.90) value else sign(value) * (0.90 + 0.08 * tanh((level - 0.90) / 0.08))
        }

        /** 256-point DFT at 12 Hz: bounded work and a real signal for the visualizer. */
        fun spectrum(samples: DoubleArray, start: Int): List<Int> = List(128) { bin ->
            var real = 0.0; var imaginary = 0.0
            for (i in samples.indices) {
                val value = samples[(start + i) % samples.size] * (0.5 - 0.5 * cos(2 * PI * i / (samples.size - 1)))
                val phase = 2 * PI * bin * i / samples.size
                real += value * cos(phase); imaginary -= value * sin(phase)
            }
            val magnitude = sqrt(real * real + imaginary * imaginary) / (samples.size / 4)
            (((20 * log10(magnitude.coerceAtLeast(1e-8)) + 80) / 80) * 255).roundToInt().coerceIn(0, 255)
        }
    }
}

/** RBJ peaking filter; one independent delay state per channel. */
internal class Biquad(frequency: Double, sampleRate: Double, db: Double) {
    private val a = 10.0.pow(db / 40.0)
    private val omega = 2 * PI * frequency / sampleRate
    private val alpha = sin(omega) / 2
    private val a0 = 1 + alpha / a
    private val b0 = (1 + alpha * a) / a0
    private val b1 = -2 * cos(omega) / a0
    private val b2 = (1 - alpha * a) / a0
    private val a1 = b1
    private val a2 = (1 - alpha / a) / a0
    private var x1 = 0.0; private var x2 = 0.0; private var y1 = 0.0; private var y2 = 0.0
    fun process(x: Double): Double {
        val y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        return y
    }
}
