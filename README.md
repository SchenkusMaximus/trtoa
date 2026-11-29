# trtoa (TrainerRoad to all)

Export your TrainerRoad workouts to platforms that TrainerRoad does not support natively.

## Install on Firefox

1. Download `trtoa.xpi` from the [latest release](https://github.com/SchenkusMaximus/trtoa/releases/latest).
2. In Firefox, open `about:addons`, click the gear icon, choose “Install Add-on From File…” and select the `.xpi`.

## Currently supported exports

- **Zwift (`.zwo`)** — the “Export .zwo” button downloads the current workout as a `.zwo` file.
- **intervals.icu** — the “Add to intervals.icu” button saves the workout to your library and schedules it on your calendar (API key required, see the extension's settings).

On TrainerRoad’s Career page, the **Today’s Workout** card defaults to **Add to intervals.icu**. In the extension’s Options, use **Default workout page action** to choose **Export .zwo** or keep TrainerRoad’s **Open in App** button instead. **View Details** is unchanged. The card does not contact intervals.icu until you click the export button.

Not associated with TrainerRoad or Zwift.
