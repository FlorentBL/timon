---
type: fixed
---
Agents reading a timeline or a search (X and pages like it) with `get_page_text` now get the posts: a numbered list with each post's author, date and link, instead of an empty page or one undivided block, because the tool waits a few seconds for a feed that has not drawn its posts yet. `max_items` keeps only the first posts.
