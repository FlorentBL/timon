---
type: fixed
---
A background job a mission started keeps its access to Timon when a later message or a child mission's return relaunches the mission, instead of failing with `401 unauthorized`; its access still ends with the mission.
