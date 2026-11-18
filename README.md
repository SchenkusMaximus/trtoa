# trzwo
Firefox extension: Zwift ZWO Download for TrainerRoad

A useful tool for cycling and triathlon enthusiasts who train with
both TrainerRoad and Zwift. With a single click on the ‘Export .zwo’ button on
any TrainerRoad workout page, your workout is converted to a ZWO file,
ready to be used in Zwift. Once you move the downloaded file to your
Zwift directory, it seamlessly integrates into your ‘Custom Workouts’
list for your next session.

The tool converts steady-state intervals, ramps, and
over-unders. There are options available to tweak the workout intervals
for more Zwift XP.

Here’s how easy it is:

1. Install this extension (see below).
2. Visit your chosen workout on TrainerRoad.
3. Use the ‘Export .zwo’ button to convert and download the workout.
4. Place the file in your Zwift ‘Workouts’ folder, under your Zwift ID directory.

Installing in Firefox:

1. Download or clone this repository.
2. In Firefox, open `about:debugging`, choose ‘This Firefox’, click
   ‘Load Temporary Add-on…’, and select `package/manifest.json`.
3. Temporary add-ons must be reloaded after every Firefox restart. For a
   permanent installation, the add-on must be signed through
   <https://addons.mozilla.org>.

User-configurable options (available from the extension's preferences in `about:addons`):
1. Ramp to Steady-State Conversion:
    - None: Leave the ramps as found in the TrainerRoad workout.
    - Internal: Leave only warmup/cooldown ramps (if any).
    - All: Convert all ramps to steady-state intervals.
2. Steady-State to Over-Under Conversion:
   - Strict: Each power target must match exactly when recognizing over-unders.
   - Loose: Some minor variation in power targets is allowed.
   - None: Leave the individual steady-state intervals alone.
3. Intervals.icu export (off by default): when a session from the
   TrainerRoad calendar is added to intervals.icu, pin the TrainerRoad
   session and then switch it to the TrainerRoad Outside version. The
   session is pinned first, so TrainerRoad AI does not reprogram it when
   it is switched to Outside.

Intervals.icu export (optional):

A second button, ‘Add to intervals.icu’, appears below the workout
action buttons on TrainerRoad workout pages. It saves the workout in
a folder of your intervals.icu workout library and schedules it on
your intervals.icu calendar for the planned day (the current day when
the page does not come from the TrainerRoad calendar). When a workout
with the same name is already in the folder, it is not copied again:
the existing library workout is used. When the session comes from the
TrainerRoad calendar and the corresponding option is enabled, the
TrainerRoad session is also pinned and switched to its Outside version.

To set it up:

1. Open the extension's intervals.icu account page (linked from the
   extension's settings in `about:addons`, or just click the button to
   be redirected there).
2. Enter your intervals.icu API key (from the intervals.icu settings
   page, Developer Settings) and click ‘Test’.
3. Choose the workout folder where workouts will be saved and click
   ‘Add’.

Need help importing workouts? Zwift Support offers a comprehensive guide here:

<https://support.zwift.com/en_us/custom-workouts-ryGOTVEPs>

Source code available at <https://github.com/jsmattsonjr/trzwo>

Please report any issues via <https://github.com/jsmattsonjr/trzwo/issues.>

Recent issues:

*  9 May 2024 - Workout bodies were empty, because the format of the
                TrainerRoad workout files changed slightly.
* 25 May 2024 - The ZWO button didn't appear, because the 'Schedule'
                button was changed to 'Add to Calendar'.
* 25 Oct 2026 - The ZWO button didn't appear and workout conversion
                failed, because TrainerRoad redesigned its web app:
                the action buttons were rearranged, the workout API
                moved under '/app/api', and the workout payload fields
                were renamed ('tick'/'ftpPercent' replaced
                'Seconds'/'FtpPercent'). Also ported to Firefox.


Not associated with TrainerRoad or Zwift.
