package com.musync.desktop

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.*
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder

class MusyncAudioProcessorTest {
    @Test fun normalizationControlsAreIndependentAndIntensityCanBypass() {
        fun gain(rms: Double, settings: MusyncDspSettings) = MusyncAudioProcessor.normalizationGain(rms, settings)
        assertEquals(1.0, gain(0.01, MusyncDspSettings(normalizationIntensity = 0.0)), 1e-9)
        assertEquals(1.0, gain(0.8, MusyncDspSettings(normalizationIntensity = 0.0)), 1e-9)
        assertEquals(1.0, gain(0.01, MusyncDspSettings(quietGainDb = 0.0)), 1e-9)
        assertEquals(1.0, gain(0.8, MusyncDspSettings(loudReductionDb = 0.0)), 1e-9)
        assertEquals(10.0.pow(6.0 / 20), gain(0.01, MusyncDspSettings(quietGainDb = 6.0)), 1e-9)
        assertEquals(10.0.pow(-3.0 / 20), gain(0.8, MusyncDspSettings(loudReductionDb = 6.0, normalizationIntensity = 50.0)), 1e-9)
        assertTrue(gain(0.01, MusyncDspSettings(quietGainDb = Double.NaN)).isFinite())
    }

    @Test fun completePcmPipelineNormalizesAndLimitsBoostWithoutClipping() {
        fun process(amplitude: Double, settings: MusyncDspSettings): Pair<Double, Double> {
            NativeAudioState.settings = settings
            val processor = MusyncAudioProcessor()
            processor.configure(AudioFormat(48000, 2, C.ENCODING_PCM_16BIT)); processor.flush()
            var peak = 0.0; var power = 0.0; var count = 0
            for (block in 0 until 100) {
                val input = ByteBuffer.allocateDirect(4800 * 4).order(ByteOrder.nativeOrder())
                for (i in 0 until 4800) {
                    val sample = (amplitude * 32767 * sin(2 * PI * 1000 * i / 48000)).roundToInt().toShort()
                    input.putShort(sample); input.putShort(sample)
                }
                input.flip(); processor.queueInput(input)
                val output = processor.output.order(ByteOrder.nativeOrder())
                while (output.hasRemaining()) {
                    val value = output.short / 32768.0
                    peak = max(peak, abs(value))
                    if (block > 90) { power += value * value; count++ }
                }
            }
            processor.reset()
            return Pair(peak, sqrt(power / count))
        }
        val normalized = process(0.6, MusyncDspSettings(normalize = true))
        assertEquals(0.1259, normalized.second, 0.01)
        val boosted = process(0.8, MusyncDspSettings(true, List(5) { 12.0 }, normalize = true, boost = true))
        assertTrue(boosted.first <= 0.98)
        assertTrue(boosted.second.isFinite())
        val silence = process(0.0, MusyncDspSettings(normalize = true, boost = true))
        assertEquals(0.0, silence.first, 0.0)
        NativeAudioState.settings = MusyncDspSettings()
    }

    @Test fun finalGuardBoundsExtremeInputsAndPreservesQuietAudio() {
        for (i in -10000..10000) {
            val input = i / 100.0
            val output = MusyncAudioProcessor.safeSample(input)
            assertTrue(output.isFinite())
            assertTrue(abs(output) <= 0.98)
            if (abs(input) <= 0.9) assertEquals(input, output, 1e-12)
        }
        assertEquals(0.0, MusyncAudioProcessor.safeSample(Double.NaN), 0.0)
        assertEquals(0.0, MusyncAudioProcessor.safeSample(Double.POSITIVE_INFINITY), 0.0)
    }

    @Test fun flatEqualizerPreservesSignalWithoutCrossChannelState() {
        val left = Biquad(1000.0, 44100.0, 0.0)
        val right = Biquad(1000.0, 44100.0, 0.0)
        for (i in 0..4096) {
            val sample = 0.2 * sin(2 * PI * i / 44.1)
            assertEquals(sample, left.process(sample), 1e-10)
            assertEquals(0.0, right.process(0.0), 1e-10)
        }
    }

    @Test fun bandBoostHasExpectedGainAtCenterFrequency() {
        val filter = Biquad(1000.0, 48000.0, 6.0)
        var inputPower = 0.0; var outputPower = 0.0
        for (i in 0..48000) {
            val input = 0.1 * sin(2 * PI * 1000 * i / 48000)
            val output = filter.process(input)
            if (i > 24000) { inputPower += input * input; outputPower += output * output }
        }
        assertEquals(6.0, 10 * log10(outputPower / inputPower), 0.01)
    }

    @Test fun spectrumDetectsActualToneAndSilence() {
        val silent = MusyncAudioProcessor.spectrum(DoubleArray(256), 0)
        assertTrue(silent.all { it == 0 })
        val tone = MusyncAudioProcessor.spectrum(DoubleArray(256) { 0.7 * sin(2 * PI * 16 * it / 256) }, 0)
        assertEquals(16, tone.indices.maxBy { tone[it] })
        assertTrue(tone[16] > 240)
        assertTrue(tone[64] < 30)
    }
}
