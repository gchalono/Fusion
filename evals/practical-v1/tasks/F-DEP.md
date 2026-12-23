Add tags to this Flask blog application (flaskr: server-rendered templates, SQLite storage). The parts depend on each other, so plan the order.

1. **Storage:** extend `schema.sql` so posts can have any number of tags, with tags shared between posts. `flask init-db` creates (and resets) everything.
2. **Editing:** the create and edit forms get a text field named `tags` that takes comma-separated tags. Tags are trimmed and lowercased, empty entries are ignored, and duplicates are removed. The edit form is prefilled with the post's current tags, and saving it replaces the post's tag set. Only the post's author can change its tags (existing authorization rules apply). A title is still required.
3. **Display:** the index page shows each post's tags as links to `/tag/<name>`.
4. **Tag page:** `GET /tag/<name>` lists the posts carrying that tag, most recent first. The name match is case-insensitive. An unknown tag returns 200 with the message "No posts tagged <name>.".
5. **Deletion:** deleting a post removes its tag associations. Other posts keep their tags.

Add tests for each part. The existing test suite must keep passing.
