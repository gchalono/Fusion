Add "likes" to this Flask blog application (flaskr: server-rendered templates, SQLite storage).

- A logged-in user can like any post, including their own, by sending `POST /<post_id>/like`. Sending it again removes the like, so each user can like a post at most once. The response redirects to the index page.
- An anonymous request to that endpoint is redirected to the login page and changes nothing. A request for a nonexistent post returns 404. The endpoint only accepts POST.
- The index page shows each post's like count as "N like" or "N likes" (e.g. "0 likes", "1 like", "3 likes"). Logged-in users get a Like button that posts to the endpoint.
- Likes are stored in the SQLite database, defined in `schema.sql`, so they persist across application restarts. `flask init-db` resets them along with everything else. Deleting a post must keep working when the post has likes.

Add tests for the new behaviour. The existing test suite must keep passing.
