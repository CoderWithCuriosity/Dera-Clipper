"""Hashtags are a separate field from the title and description (clipper/copy.py)."""
from clipper.copy import _validate, clean_hashtags, heuristic_copy, write_copy


def test_hashtags_drop_the_hash_sign_spaces_and_repeats():
    assert clean_hashtags("#Funny, wow!! #funny  bro") == ["Funny", "wow", "bro"]


def test_hashtags_are_capped_and_long_tags_shortened():
    tags = clean_hashtags([f"tag{i}" for i in range(12)])
    assert len(tags) == 8
    assert len(clean_hashtags(["x" * 80])[0]) == 30


def test_model_output_keeps_hashtags_apart_from_title_and_description():
    copy = _validate({"title": "Gym fail", "description": "He missed the bar.", "hashtags": ["#gym", "fail"]})
    assert copy == {"title": "Gym fail", "description": "He missed the bar.", "hashtags": ["gym", "fail"]}
    assert "#" not in copy["description"]


def test_model_output_without_hashtags_still_validates():
    assert _validate({"title": "Just a title"})["hashtags"] == []


def test_heuristic_copy_gives_content_words_and_skips_common_ones():
    text = "The funny part of the story is that everything went wrong. Nobody expected the ending."
    copy = heuristic_copy(text, 0)
    assert "funny" in copy["hashtags"]
    assert "the" not in copy["hashtags"]
    assert all(t.isalnum() for t in copy["hashtags"])


def test_write_copy_without_a_model_still_returns_a_hashtags_list():
    assert write_copy("", [], 0)["hashtags"] == []
    assert isinstance(write_copy("Some words spoken in this clip.", [], 0)["hashtags"], list)
