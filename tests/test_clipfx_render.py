"""The per-clip extras in a real FFmpeg render: jump cuts shorten the clip, and a sound hit goes on the
joined timeline. Uses the sample video from conftest."""
import subprocess

from clipper import clipfx, media


def _sound(ffmpeg_bin, path):
    subprocess.run([ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "sine=frequency=880:duration=0.8", str(path)], check=True)
    return path


def test_jump_cuts_shorten_the_clip_and_a_sound_hit_is_mixed_in(ffmpeg_bin, sample_video, tmp_path):
    ff = media.Ffmpeg(ffmpeg_bin)
    # Speech at 1-2 s and 4-5 s with a 2 s gap between: the gap is cut out.
    words = [{"word": "hello", "start": 1.0, "end": 1.5}, {"word": "there", "start": 1.6, "end": 2.0},
             {"word": "wow", "start": 4.0, "end": 4.4}, {"word": "friends", "start": 4.5, "end": 5.0}]
    segments = [{"start": 1.0, "end": 2.0, "text": "hello there"}, {"start": 4.0, "end": 5.0, "text": "wow friends"}]
    parts, _ = clipfx.jump_cut([(0.5, 7.0)], None, words)
    assert sum(b - a for a, b in parts) < 6.5          # 6.5 s of range, minus the silence
    hits = clipfx.hit_times(words, parts, lead=0.0)
    # "wow" starts 1.3 s into the joined clip: the first kept run is about 1.2 s long.
    assert hits and hits[0][1] == "wow" and abs(hits[0][0] - 1.3) < 0.3

    effect = media.Effect(path=_sound(ffmpeg_bin, tmp_path / "hit.wav"), kind="sound", at=hits[0][0], duration=0.8)
    captions = media.build_mix_captions_ass(segments, words, parts, 640, 360, "classic", emphasis=True)
    out = ff.render_mix(sample_video, tmp_path / "clip.mp4", parts, work_dir=tmp_path / "w",
                        orientation="landscape", resolution="720p", captions=captions, effects=[effect],
                        sources=None)
    rendered = ff.probe(out)["duration"]
    expected = sum(b - a for a, b in parts)
    assert abs(rendered - expected) < 0.6              # the clip is the length of the kept parts
    assert ff.probe(out)["has_audio"]
