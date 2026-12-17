---
type: changed
---
The daemon keeps more of its database in memory (a 64 MB page cache and a 256 MB memory map), so boards, conversations and searches read faster on a large install; `TIMON_SQLITE_CACHE_MB` and `TIMON_SQLITE_MMAP_MB` change these sizes.
