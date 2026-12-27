# Two terminals side by side, and a dropped file (F-174-T06)

About five minutes on the Mac that runs NERV, after `nerv update`. It decides whether herdr can go
([what moves over](../decisions/web-terminals.md#6-what-moves-over-from-herdr)).

1. Open `http://127.0.0.1:4317/coding` in the browser of that Mac and open two terminals in a repository.
2. Drag one by its title bar to an edge of the other. Expected: they stand side by side and do not overlap.
3. Drag a file from Desktop or Downloads in Finder onto one of them. Expected: its path appears in quotes; nothing runs
   and nothing is uploaded.
4. Reload the page. Expected: both windows are where they were.

Reply "terminals ok", or what is wrong.
