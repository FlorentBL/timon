---
type: fixed
---
On Windows, when the session's data protection (DPAPI) is locked, Timon now says so after about 15 seconds instead of timing out after 180 seconds, and tells you to sign out of Windows and back in, which `timon service status` and the daemon log also state.
