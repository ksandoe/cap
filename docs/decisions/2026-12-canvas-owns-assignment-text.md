# Decision: Canvas owns the assignment's title and description; CAP shows status

**Date:** 2026-12-31. Written by Claude for Kent. **Status: decided** (Kent, 2026-12-31). Built; not yet deployed (deploy after the readiness run, Jan 2–5).

## What was decided

1. **The landing page (the CAP page inside the Canvas assignment's frame) no longer shows a title or description.** Canvas shows the assignment's own title and description right above the frame, so CAP repeated them, and the two copies could drift apart. The page keeps to what only CAP knows: the test-course banner, how the activity opens (the bullets, and for a survey the "I finished" box), the student's progress, whether the grade reached Canvas, and the button.
2. **The activity title stays.** It labels the choices on the setup page and heads the activity in the new tab, where Canvas isn't visible.
3. **The activity description becomes an optional note for staff.** Students no longer see it anywhere. The Activities page labels it that way and accepts it empty; too long (over 2000 characters) is still refused.

## Why

Kent: "canvas also has a title and space to enter a description. it is completely redundant with the activity title and description. i think canvas is the better place for that information, whereas the app should control the status lines."

## Alternatives rejected

- **Keep both.** Two places to write the same text, and students see whichever one was left stale.
- **Show the Canvas assignment's title in the new tab instead of the activity title.** CAP keeps the title Canvas sent at launch, so this is possible, but nothing asks for it yet; the activity title is what instructors chose on the setup page.
