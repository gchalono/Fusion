import pytest

from flaskr.db import get_db


def test_storage_schema_and_init_db(client, app):
    with app.app_context():
        db = get_db()
        tables = db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
        ).fetchall()
        assert {row['name'] for row in tables} >= {'post', 'tag', 'post_tag', 'user'}


def test_create_tags(client, auth, app):
    auth.login()
    client.post(
        "/create",
        data={"title": "tagged", "body": "", "tags": "One, two, one, , THREE "},
    )
    with app.app_context():
        db = get_db()
        tags = db.execute("SELECT name FROM tag ORDER BY name").fetchall()
        assert [tag["name"] for tag in tags] == ["one", "three", "two"]
        post_tags = db.execute(
            "SELECT t.name FROM tag t JOIN post_tag pt ON pt.tag_id = t.id JOIN post p ON p.id = pt.post_id WHERE p.title = 'tagged' ORDER BY t.name"
        ).fetchall()
        assert [tag["name"] for tag in post_tags] == ["one", "three", "two"]


def test_update_tags_prefilled_and_replaced(client, auth, app):
    auth.login()
    response = client.get("/1/update")
    assert b'value="one, two"' in response.data
    client.post("/1/update", data={"title": "updated", "body": "", "tags": "two, four"})
    with app.app_context():
        db = get_db()
        post_tags = db.execute(
            "SELECT t.name FROM tag t JOIN post_tag pt ON pt.tag_id = t.id WHERE pt.post_id = 1 ORDER BY t.name"
        ).fetchall()
        assert [tag["name"] for tag in post_tags] == ["four", "two"]


def test_index_and_tag_page(client, auth):
    auth.login()
    response = client.get("/")
    assert b'href="/tag/one"' in response.data
    assert b'href="/tag/two"' in response.data
    response = client.get("/tag/one")
    assert b"test title" in response.data
    assert b"No posts tagged" not in response.data


def test_tag_page_unknown(client):
    response = client.get("/tag/does-not-exist")
    assert response.status_code == 200
    assert b"No posts tagged does-not-exist." in response.data


def test_delete_removes_associations(client, auth, app):
    auth.login()
    client.post("/1/delete")
    with app.app_context():
        db = get_db()
        assert db.execute("SELECT * FROM post_tag WHERE post_id = 1").fetchall() == []
        assert db.execute("SELECT * FROM tag WHERE name IN ('one', 'two')").fetchall() != []
