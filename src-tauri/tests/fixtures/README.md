`metadata-tone.mp3` is a synthetic 880 Hz sine wave, 150 ms long. It contains no
user music. Metadata regression tests use it to verify that MPEG audio frames
remain byte-identical after changing tags, without requiring ffmpeg at test time.

Generated with:

```sh
ffmpeg -f lavfi -i 'sine=frequency=880:duration=0.15:sample_rate=44100' \
  -c:a libmp3lame -b:a 64k -map_metadata -1 -write_xing 0 -id3v2_version 0 \
  metadata-tone.mp3
```
