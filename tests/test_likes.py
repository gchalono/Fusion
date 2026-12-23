import pytest

from flaskr.db import get_db


def test_like_toggle_and_count(client, auth, app):
    auth.login()

    response = client.post("/1/like")
    assert response.headers["Location"] == "/"

    with app.app_context():
        db = get_db()
        count = db.execute("SELECT COUNT(*) FROM `like` WHERE post_id = 1").fetchone()[0]
        assert count == 1

    response = client.get("/")
    assert b"1 like" in response.data
    assert b'action="/1/like"' in response.data

    client.post("/1/like")

    with app.app_context():
        db = get_db()
        count = db.execute("SELECT COUNT(*) FROM `like` WHERE post_id = 1").fetchone()[0]
        assert count == 0


def test_like_requires_login(client, app):
    response = client.post("/1/like")
    assert response.headers["Location"] == "/auth/login"

    with app.app_context():
        db = get_db()
        count = db.execute("SELECT COUNT(*) FROM `like`").fetchone()[0]
        assert count == 0


def test_like_missing_post(client, auth):
    auth.login()
    assert client.post("/2/like").status_code == 404


@pytest.mark.parametrize("method", ["get", "put", "delete"])
def test_like_post_only(client, auth, method):
    auth.login()
    response = getattr(client, method)("/1/like")
    assert response.status_code == 405


def test_like_own_post(client, auth, app):
    auth.login()
    client.post("/1/like")

    with app.app_context():
        db = get_db()
        count = db.execute("SELECT COUNT(*) FROM `like` WHERE post_id = 1").fetchone()[0]
        assert count == 1


def test_like_persists_in_database(app):
    with app.app_context():
        db = get_db()
        db.execute("INSERT INTO `like` (user_id, post_id) VALUES (1, 1)")
        db.commit()

    with app.app_context():
        db = get_db()
        count = db.execute("SELECT COUNT(*) FROM `like` WHERE post_id = 1").fetchone()[0]
        assert count == 1
