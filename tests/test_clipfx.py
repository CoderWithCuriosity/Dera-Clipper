"""Jump cuts, sound hits and emphasis captions (clipper/clipfx.py)."""
from clipper import clipfx
from clipper.media import _caption_lines, build_mix_captions_ass


def w(text, start, end):
    return {"word": text, "start": start, "end": end}


def test_a_long_pause_is_cut_and_a_short_one_is_kept():
    words = [w("hello", 0.0, 0.5), w("there", 0.6, 1.0),        # 0.1 s pause: kept
             w("friends", 2.0, 2.5)]                            # 1.0 s pause: cut
    parts, sources = clipfx.jump_cut([(0.0, 3.0)], None, words)
    assert sources is None
    assert len(parts) == 2
    assert parts[0][0] == 0.0 and parts[0][1] >= 1.0          # first run ends just after "there"
    assert parts[1][0] <= 2.0 and parts[1][1] >= 2.5          # second run starts just before "friends"


def test_jump_cut_keeps_the_source_of_each_part():
    # Part 1 (0-1 s) has one word. Part 2 (10-13.5 s) has a 2 s pause inside it, so it splits in two.
    words = [w("a", 0.0, 0.5), w("b", 10.5, 11.0), w("c", 13.0, 13.4)]
    parts, sources = clipfx.jump_cut([(0.0, 1.0), (10.0, 13.5)], [0, 2], words)
    assert sources == [0, 2, 2]
    assert len(parts) == 3


def test_jump_cut_does_nothing_without_word_timings():
    parts, sources = clipfx.jump_cut([(5.0, 9.0)], None, None)
    assert parts == [(5.0, 9.0)] and sources is None


def test_a_part_with_no_speech_is_removed():
    words = [w("hi", 0.0, 0.5)]
    parts, _ = clipfx.jump_cut([(0.0, 1.0), (5.0, 6.0)], None, words)
    assert parts == [(0.0, 0.6)]


def test_hit_times_places_a_sound_on_a_trigger_word_on_the_joined_timeline():
    words = [w("wow", 1.0, 1.4), w("cats", 2.0, 2.4), w("money,", 8.0, 8.4)]
    hits = clipfx.hit_times(words, [(0.0, 5.0), (7.0, 10.0)], lead=2.0)
    # "wow" at 1.0 s in the first part: 2.0 (intro) + 1.0 = 3.0 on the joined timeline.
    assert hits[0] == (3.0, "wow")
    # "money," at 8.0 s in the second part: 2.0 + 5.0 (first part) + 1.0 = 8.0.
    assert hits[1] == (8.0, "money")


def test_hit_times_skips_words_cut_out_and_spaces_hits():
    words = [w("wow", 1.0, 1.2), w("no", 1.5, 1.7), w("bro", 4.0, 4.2)]
    hits = clipfx.hit_times(words, [(0.0, 10.0)])
    assert [c for _, c in hits] == ["wow", "bro"]   # "no" is too close to "wow" to play


def test_hit_placements_pick_a_tagged_sound_and_fall_back_to_any_sound():
    rows = [{"id": "a", "duration": 1.0, "tags_json": '["money"]'},
            {"id": "b", "duration": 0.5, "tags_json": '["pop"]'}]
    placed = clipfx.hit_placements([(3.0, "money"), (9.0, "wow")], rows, seed="clip-1")
    assert placed[0]["effect_id"] == "a" and placed[0]["at"] == 3.0
    assert placed[1]["effect_id"] in ("a", "b")          # no "wow" sound: any sound
    assert clipfx.hit_placements([(3.0, "money")], [], seed="x") == []


def test_emphasis_words_numbers_and_all_caps():
    assert clipfx.is_emphasis("100")
    assert clipfx.is_emphasis("DONE")
    assert clipfx.is_emphasis("never,")
    assert not clipfx.is_emphasis("house")
    assert not clipfx.is_emphasis("I")                    # a single capital letter is not emphasis


def test_emphasis_colours_only_the_emphasised_words_in_captions():
    words = [w("I", 0.0, 0.2), w("never", 0.3, 0.6), w("bought", 0.7, 1.0), w("100", 1.1, 1.4)]
    plain = _caption_lines([], words, 0.0, 2.0, karaoke=False, emphasis=False)
    coloured = _caption_lines([], words, 0.0, 2.0, karaoke=False, emphasis=True)
    assert "\\c&H00FFFF&" not in plain[0][2]
    assert coloured[0][2].count("\\c&H00FFFF&") == 2      # "never" and "100"
    assert "bought" in coloured[0][2]


def test_captions_document_has_emphasis_only_when_asked():
    words = [w("free", 0.0, 0.4), w("stuff", 0.5, 0.9)]
    off = build_mix_captions_ass([], words, [(0.0, 2.0)], 1280, 720, "classic", emphasis=False)
    on = build_mix_captions_ass([], words, [(0.0, 2.0)], 1280, 720, "classic", emphasis=True)
    assert "\\c&H00FFFF&" not in off
    assert "\\c&H00FFFF&" in on
