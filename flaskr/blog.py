from flask import Blueprint
from flask import flash
from flask import g
from flask import redirect
from flask import render_template
from flask import request
from flask import url_for
from werkzeug.exceptions import abort

from .auth import login_required
from .db import get_db

bp = Blueprint("blog", __name__)


@bp.route("/")
def index():
    """Show all the posts, most recent first."""
    db = get_db()
    posts = db.execute(
        "SELECT p.id, title, body, created, author_id, username"
        " FROM post p JOIN user u ON p.author_id = u.id"
        " ORDER BY created DESC"
    ).fetchall()
    tags = db.execute(
        "SELECT pt.post_id, t.name"
        " FROM post_tag pt JOIN tag t ON pt.tag_id = t.id"
        " ORDER BY t.name"
    ).fetchall()
    post_tags = {}
    for tag in tags:
        post_tags.setdefault(tag["post_id"], []).append(tag["name"])
    return render_template("blog/index.html", posts=posts, post_tags=post_tags)


def get_post(id, check_author=True):
    """Get a post and its author by id.

    Checks that the id exists and optionally that the current user is
    the author.

    :param id: id of post to get
    :param check_author: require the current user to be the author
    :return: the post with author information
    :raise 404: if a post with the given id doesn't exist
    :raise 403: if the current user isn't the author
    """
    post = (
        get_db()
        .execute(
            "SELECT p.id, title, body, created, author_id, username"
            " FROM post p JOIN user u ON p.author_id = u.id"
            " WHERE p.id = ?",
            (id,),
        )
        .fetchone()
    )

    if post is None:
        abort(404, f"Post id {id} doesn't exist.")

    if check_author and post["author_id"] != g.user["id"]:
        abort(403)

    return post


def _parse_tags(raw_tags):
    tags = []
    seen = set()
    for tag in raw_tags.split(","):
        tag = tag.strip().lower()
        if tag and tag not in seen:
            seen.add(tag)
            tags.append(tag)
    return tags


def _save_tags(db, post_id, tags):
    db.execute("DELETE FROM post_tag WHERE post_id = ?", (post_id,))
    for tag in tags:
        tag_id = db.execute("SELECT id FROM tag WHERE name = ?", (tag,)).fetchone()
        if tag_id is None:
            cur = db.execute("INSERT INTO tag (name) VALUES (?)", (tag,))
            tag_id = cur.lastrowid
        else:
            tag_id = tag_id["id"]
        db.execute(
            "INSERT OR IGNORE INTO post_tag (post_id, tag_id) VALUES (?, ?)",
            (post_id, tag_id),
        )


@bp.route("/create", methods=("GET", "POST"))
@login_required
def create():
    """Create a new post for the current user."""
    if request.method == "POST":
        title = request.form["title"]
        body = request.form["body"]
        raw_tags = request.form.get("tags", "")
        error = None

        if not title:
            error = "Title is required."

        if error is not None:
            flash(error)
        else:
            db = get_db()
            cur = db.execute(
                "INSERT INTO post (title, body, author_id) VALUES (?, ?, ?)",
                (title, body, g.user["id"]),
            )
            _save_tags(db, cur.lastrowid, _parse_tags(raw_tags))
            db.commit()
            return redirect(url_for("blog.index"))

    return render_template("blog/create.html")


@bp.route("/<int:id>/update", methods=("GET", "POST"))
@login_required
def update(id):
    """Update a post if the current user is the author."""
    post = get_post(id)
    db = get_db()
    current_tags = db.execute(
        "SELECT t.name FROM tag t JOIN post_tag pt ON pt.tag_id = t.id WHERE pt.post_id = ? ORDER BY t.name",
        (id,),
    ).fetchall()

    if request.method == "POST":
        title = request.form["title"]
        body = request.form["body"]
        raw_tags = request.form.get("tags", "")
        error = None

        if not title:
            error = "Title is required."

        if error is not None:
            flash(error)
        else:
            db.execute(
                "UPDATE post SET title = ?, body = ? WHERE id = ?", (title, body, id)
            )
            _save_tags(db, id, _parse_tags(raw_tags))
            db.commit()
            return redirect(url_for("blog.index"))

    return render_template(
        "blog/update.html",
        post=post,
        tags=", ".join(tag["name"] for tag in current_tags),
    )


@bp.route("/tag/<name>")
def tag(name):
    db = get_db()
    posts = db.execute(
        "SELECT p.id, title, body, created, author_id, username"
        " FROM post p JOIN user u ON p.author_id = u.id"
        " JOIN post_tag pt ON pt.post_id = p.id"
        " JOIN tag t ON t.id = pt.tag_id"
        " WHERE t.name = ?"
        " ORDER BY created DESC",
        (name.lower(),),
    ).fetchall()
    if not posts:
        return render_template("blog/tag.html", name=name, posts=[])
    post_ids = [post["id"] for post in posts]
    tags = db.execute(
        f"SELECT pt.post_id, t.name FROM post_tag pt JOIN tag t ON pt.tag_id = t.id WHERE pt.post_id IN ({','.join('?' for _ in post_ids)}) ORDER BY t.name",
        post_ids,
    ).fetchall()
    post_tags = {}
    for tag in tags:
        post_tags.setdefault(tag["post_id"], []).append(tag["name"])
    return render_template("blog/tag.html", name=name, posts=posts, post_tags=post_tags)


@bp.route("/<int:id>/delete", methods=("POST",))
@login_required
def delete(id):
    """Delete a post.

    Ensures that the post exists and that the logged in user is the
    author of the post.
    """
    get_post(id)
    db = get_db()
    db.execute("DELETE FROM post_tag WHERE post_id = ?", (id,))
    db.execute("DELETE FROM post WHERE id = ?", (id,))
    db.commit()
    return redirect(url_for("blog.index"))
