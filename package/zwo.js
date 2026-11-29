/**
 * This is the content script for a Firefox extension.
 *
 * The script adds export actions to TrainerRoad workout pages and optionally
 * replaces the native Open in App action on the Career page's workout card.
 */


/**
 * Enum representing the types of intervals in a ZWO file.
 * @enum {string}
 * @readonly
 */
const IntervalType = Object.freeze({
  STEADY_STATE: 'SteadyState', // Constant power target for the duration
  RAMP: 'Ramp', // Linearly increasing/decreasing power target over the duration
  OVER_UNDER: 'IntervalsT', // Alternating constant power targets
});


/**
 * Determines the Zwift intervals from the provided workout data based on the
 * given options. The workout data is expected to be an array of objects with
 * 'Seconds' [sic] and 'FtpPercent' attributes, indicating the power target
 * beginning at the given time.
 * @param {Array} data - The workout data to analyze.
 * @param {Object} options - The options for analyzing the intervals.
 * @return {Array} - The array of Zwift intervals.
 */
function getZwiftIntervals(data, options) {
  /**
   * Checks if the provided workout data follows the expected
   * conventions.
   * @param {Array} data - The workout data to validate.
   * @return {boolean} - True if the workout data is valid, false otherwise.
   */
  function validWorkoutData(data) {
    if (!Array.isArray(data)) {
      console.log('WorkoutData is not an array');
      return false;
    }
    if (data.length < 2) {
      console.log('WorkoutData has less than 2 data points');
      return false;
    }
    if (data.some((dataPoint, index) =>
      typeof dataPoint?.Seconds !== 'number' || dataPoint.Seconds < 0 ||
      typeof dataPoint?.FtpPercent !== 'number' || dataPoint.FtpPercent < 0 ||
      dataPoint.Seconds % 1000 !== 0 ||
      (index > 0 && (data[index].Seconds <= data[index - 1].Seconds)))) {
      console.log('WorkoutData contains invalid data points');
      return false;
    }
    return true;
  }


  /**
   * Finds the simple (steady state and ramp) intervals in a dataset based on
   * changes in slope.
   * @param {Array} data - The dataset containing 'Seconds' and 'FtpPercent'
   *                       attributes.
   * @param {Object} options - Additional options for calculating intervals.
   * @return {Array} - An array of intervals
   */
  function getSimpleIntervals(data, options) {
    /**
     * Determines if there is a slope change at the given point.
     * @param {number} index - The index to check for slope change.
     * @return {boolean} - True if there is a slope change, false otherwise.
     */
    function slopeChange(index) {
      const epsilon = 1e-3;
      return Math.abs(data[index].slope - data[index - 1].slope) >= epsilon;
    }

    /**
     * Determines if ramp conversion should be performed, depending on index
     * and options.
     * @param {number} index - The index value.
     * @return {boolean} - True if ramp conversion should be performed,
     *                     false otherwise.
     */
    function doRampConversion(index) {
      return options.rampConversion === 'all' ||
          (options.rampConversion === 'internal' &&
           (index > 0 && index < data.length - 1));
    }

    // Generate a new dataset with the seconds attribute corrected and
    // an additional slope attribute, indicating the slope from that datapoint
    // to the next.
    data = data.map((dataPoint, index) => {
      const seconds = dataPoint.Seconds / 1000; // Convert from milliSeconds
      const ftpPercent = dataPoint.FtpPercent;
      if (index === data.length - 1) {
        return {seconds, ftpPercent};
      } else {
        const deltaPower = data[index + 1].FtpPercent - data[index].FtpPercent;
        const deltaTime = data[index + 1].Seconds - data[index].Seconds;
        const slope = deltaPower / (deltaTime / 1000); // %FTP/sec
        return {seconds, ftpPercent, slope};
      }
    });

    /*
     * Identify workout intervals by detecting changes in the gradient
     * (slope) of FtpPercent over time.  An interval is considered to
     * end at index i (and a new one starts at the same index) if
     * there's a slope change at index i but not at index i + 1. This
     * method is based on the observation that discontinuities in
     * FtpPercent values are not present in the dataset. Instead, only
     * the FtpPercent value immediately after a discontinuity is
     * recorded, leading to an apparent early change in slope.
     *
     * For instance, consider a scenario with a steady state interval
     * at 80% FTP followed by another at 100% FTP:
     *
     * Time (ms) | FTP %
     * ----------------------
     * 57000     | 80
     * 58000     | 80
     * 59000     | 80
     * 60000     | 100
     * 61000     | 100
     *
     * Here, the transition between 59000ms (80% ftp) to 60000ms (100%
     * ftp) involves a slope change. Ideally, there should be an
     * additional data point at 60000ms with 80% ftp to indicate a
     * sharp change (discontinuity). With the missing point, it would
     * be clear that there is no slope change at 59000ms. There is no
     * slope change at all, but the discontinuity at 60000ms does
     * still indicate the boundary between two intervals.
     *
     * With that out of the way, a simple change of slope at the same
     * target power also marks the boundary between two intervals,
     * based on the observation that an interval has only a starting
     * power target and an ending power target, and must therefore
     * have a consistent slope throughout.
     */
    const intervals = [];
    for (let index = 1, start = 0; index < data.length; index++) {
      if (index == data.length - 1 ||
          (slopeChange(index) && !slopeChange(index + 1))) {
        const duration = data[index].seconds - data[start].seconds;
        let startPower = data[start].ftpPercent;
        // Ending power target must be inferred from the slope.
        let endPower = Math.round(startPower + duration * data[start].slope);
        if (doRampConversion(index)) {
          startPower = endPower = (startPower + endPower) / 2;
        }
        // Steady state intervals have a constant target power.
        // Ramp intervals do not.
        const type = startPower === endPower ? IntervalType.STEADY_STATE :
                                               IntervalType.RAMP;
        intervals.push({type, duration, startPower, endPower});
        start = index;
      }
    }
    return intervals;
  }


  /**
   * Processes the over-under intervals in the given intervals array based on
   * the provided options.
   * @param {Array} intervals - The array of intervals to process.
   * @param {Object} options - The options for processing the intervals.
   * @return {Array} - The processed intervals array.
   */
  function processOverUnders(intervals, options) {
    /**
     * Creates an over-under interval object.
     * @param {number} start - The index of the starting simple interval.
     * @param {number} end - The index of the ending simple interval.
     * @return {Object} - The over-under interval object.
     */
    function createOverUnder(start, end) {
      let onPowerSum = 0;
      let offPowerSum = 0;
      const repeat = ((end - start + 1) / 2) | 0;
      for (let index = start; index < end; index += 2) {
        onPowerSum += intervals[index].startPower;
        offPowerSum += intervals[index + 1].startPower;
      }
      return {
        type: IntervalType.OVER_UNDER,
        repeat: repeat,
        onDuration: intervals[start].duration,
        offDuration: intervals[start + 1].duration,
        onPower: onPowerSum / repeat,
        offPower: offPowerSum / repeat,
      };
    }

    /**
     * Replaces a sequence of intervals with an over-under interval.
     * @param {number} start - The index of the first interval in the sequence.
     * @param {number} end - The index of the last interval in the sequence.
     * @return {number} - The index of the over-under interval.
     */
    function replaceOverUnderSequence(start, end) {
      let length = end - start + 1;
      // For odd-length sequences, remove the first or last interval
      // before creating the over-under. First, try to avoid splitting
      // an interval. If that's not possible, split the longer interval.
      if (length % 2 !== 0) {
        if (intervals[start].duration === intervals[start + 2].duration) {
          end--;
        } else if (intervals[end].duration === intervals[end - 2].duration) {
          start++;
        } else if (intervals[start].duration - intervals[start + 2].duration >=
                   intervals[end].duration - intervals[end - 2].duration) {
          end--;
        } else {
          start++;
        }
        length--;
      }
      // Split the first interval if it's longer than the other "on" intervals
      if (intervals[start].duration !== intervals[start + 2].duration) {
        intervals.splice(start + 1, 0, intervals[start + 2]);
        intervals[start].duration -= intervals[start + 1].duration;
        start++; end++;
      }
      // Split the last interval if it's longer than the other "off" intervals
      if (intervals[end].duration !== intervals[end - 2].duration) {
        intervals.splice(end, 0, intervals[end - 2]);
        intervals[end + 1].duration -= intervals[end].duration;
      }
      const ouInterval = createOverUnder(start, end);
      intervals.splice(start, length, ouInterval);
      return start;
    }

    /**
     * Determines if two steady-state intervals have power targets that are
     * "close enough."
     * @param {number} a - The first index.
     * @param {number} b - The second index.
     * @return {boolean} - True if the intervals are close enough,
     *                     false otherwise.
     */
    function closeMatch(a, b) {
      const epsilon = options.ouConversion === 'loose' ? 3 : 0;
      return Math.abs(intervals[a].startPower -
                      intervals[b].startPower) <= epsilon;
    }

    /**
     * Locates and converts over-under sequences in the intervals array.
     * Start is the index of the first interval in the current candidate
     * sequence. End is the index of the last interval in the current
     * candidate sequence, inclusive.
     */
    function convertOverUnderSequences() {
      const minDuration = 10; // Minimum duration for an interval
      for (let index = 0, start = undefined;
        index <= intervals.length; index++) {
        let end = index - 1;
        if (intervals[index]?.type === IntervalType.STEADY_STATE) {
          if (start === undefined) {
            // Start a new sequence
            start = index;
            continue;
          }
          if (start === index - 1) {
            // No constraints on the second interval, other than STEADY_STATE.
            // Keep the sequence going.
            continue;
          }
          if (closeMatch(index, index - 2)) {
            if ((intervals[index].duration === intervals[index - 2].duration)) {
              // Current interval perfectly matches the antepenultimate
              // interval. Keep the sequence going.
              continue;
            }
            if (start === index - 2 && intervals[index - 2].duration >=
                intervals[index].duration + minDuration) {
              /*
               * The first interval doesn't match the third, but it can be split
               * into two consecutive intervals, where the latter matches
               * the third. Keep the sequence going.
               */
              continue;
            }
            if (intervals[index].duration >=
                intervals[index - 2].duration + minDuration) {
              /*
               * The current interval doesn't match the antepenultimate
               * interval, but it can be split into two consecutive intervals,
               * where the former matches the antepenultime. End the sequence.
               */
              end = index;
            }
          }
        }
        if (start !== undefined) {
          if (end - start + 1 >= 4) {
            index = replaceOverUnderSequence(start, end);
          } else {
            index = start;
          }
          start = undefined;
        }
      }
    }

    if (options.ouConversion !== 'none') {
      convertOverUnderSequences();
    }
    return intervals;
  }

  if (!validWorkoutData(data)) {
    return [];
  }
  const simpleIntervals = getSimpleIntervals(data, options);
  return processOverUnders(simpleIntervals, options);
}


/**
 * Normalizes raw workout data points to the canonical shape used by the
 * interval analysis ('Seconds' in milliseconds and 'FtpPercent' as a
 * percentage of FTP). TrainerRoad has changed the workout data format over
 * time; the legacy format ('Seconds'/'FtpPercent'), the camelCase format
 * ('tick'/'ftpPercent') and the default PascalCase format
 * ('Tick'/'FtpPercent') are all accepted. 'Tick' and 'tick' are in seconds.
 * @param {Array} rawData - The raw workout data points.
 * @return {Array} - The normalized workout data points.
 */
function normalizeWorkoutData(rawData) {
  if (!Array.isArray(rawData)) {
    return [];
  }
  return rawData.map((point) => {
    const seconds = typeof point?.Seconds === 'number' ? point.Seconds :
                    typeof point?.Tick === 'number' ? point.Tick * 1000 :
                    typeof point?.tick === 'number' ? point.tick * 1000 :
                    undefined;
    const ftpPercent = typeof point?.FtpPercent === 'number' ? point.FtpPercent :
                       typeof point?.ftpPercent === 'number' ? point.ftpPercent :
                       undefined;
    return {Seconds: seconds, FtpPercent: ftpPercent};
  });
}


/**
 * Generates a Zwift workout file based on the provided workout and options.
 * @param {Object} workout - The workout object containing details
 *                           and intervals.
 * @param {Object} options - The options object for generating the workout.
 * @return {Object} - An object containing the filename and content of the
 *                    generated Zwift workout file.
 */
function generateZwiftWorkout(workout, options) {
  /**
   * Converts HTML to plain text by removing HTML tags and fixing up
   * whitespace.
   * @param {string} html - The HTML string to be converted.
   * @return {string} - The converted plain text.
   */
  function htmlToText(html) {
    if (!html || typeof html !== 'string') {
      return '';
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let text = doc.body.textContent;
    text = text.replace(/([\.?!])([A-Z])/g, '$1 $2');
    text = text.replace(/\s+/g, ' ');
    return text;
  }

  /**
   * Converts a zone object to a tag XML string.
   * @param {Object} zone - The zone object to convert.
   * @return {string} - The tag XML string.
   */
  function zoneToTag(zone) {
    const description = zone?.description ?? zone?.Description;
    if (!description) {
      console.log('Zone has no description');
      return '';
    }
    return `\t\t<tag name="${description}"/>`;
  }

  /**
   * Converts an interval object to an XML string representation.
   * @param {Interval} i - The interval object to convert.
   * @return {string} The string representation of the interval.
   */
  function intervalToString(i) {
  /**
   * Converts a percentage to a normalized value.
   * @param {number} percentage - The percentage to be converted.
   * @return {string} - The normalized value as a string with two
   *                    decimal places.
   */
    function normalize(percentage) {
      return (percentage / 100).toFixed(2);
    }

    switch (i.type) {
      case IntervalType.STEADY_STATE:
        return `\t\t<${i.type} Duration="${i.duration}" ` +
             `Power="${normalize(i.startPower)}"/>`;
      case IntervalType.RAMP:
        return `\t\t<${i.type} Duration="${i.duration}" ` +
             `PowerLow="${normalize(i.startPower)}" ` +
             `PowerHigh="${normalize(i.endPower)}"/>`;
      case IntervalType.OVER_UNDER:
        return `\t\t<${i.type} Repeat="${i.repeat}" ` +
             `OnDuration="${i.onDuration}" OffDuration="${i.offDuration}" ` +
             `OnPower="${normalize(i.onPower)}" ` +
             `OffPower="${normalize(i.offPower)}"/>`;
      default:
        console.log(`Unknown Zwift interval type: ${i.type}`);
        break;
    }
  }

  // TrainerRoad has renamed its payload fields over time (PascalCase to
  // camelCase in 2026); accept both spellings.
  const details = workout?.details ?? workout?.Details;
  const name = (details?.workoutName ?? details?.WorkoutName)?.trimEnd() ||
               'Unnamed Workout';
  const workoutDescription =
      `${htmlToText(details?.workoutDescription ??
                    details?.WorkoutDescription)}\n`;
  const goalDescription = `${htmlToText(details?.goalDescription ??
                                        details?.GoalDescription)}\n`;
  const zones = details?.zones ?? details?.Zones ?? [];
  const tags = zones.map(zoneToTag).join('\n');
  const rawData = workout?.workoutData ?? workout?.WorkoutData;
  const intervals = getZwiftIntervals(normalizeWorkoutData(rawData), options);
  const segments = intervals.map(intervalToString).join('\n');

  const content = `<workout_file>\n` +
    `\t<author>TrainerRoad</author>\n` +
    `\t<name>${name}</name>\n` +
    `\t<description>` +
    `<![CDATA[${workoutDescription}\n${goalDescription}]]>` +
    `</description>\n` +
    `\t<sportType>bike</sportType>\n` +
    `\t<tags>\n` +
    `${tags}\n` +
    `\t</tags>\n` +
    `\t<workout>\n` +
    `${segments}\n` +
    `\t</workout>\n` +
    `</workout_file>\n`;

  return {
    filename: `${name}.zwo`,
    content: content,
  };
}

/**
 * Fetches workout details from the TrainerRoad workout API. TrainerRoad
 * moved its API under /app in 2026; both locations are tried.
 * @param {string} workoutId - The ID of the workout.
 * @return {Promise<Object>} - A promise that resolves to the workout details.
 * @throws {Error} - If there is an error fetching the workout details.
 */
async function fetchWorkoutDetails(workoutId) {
  const urls = [
    `https://www.trainerroad.com/app/api/workoutdetails/${workoutId}`,
    `https://www.trainerroad.com/api/workoutdetails/${workoutId}`,
  ];
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        credentials: 'include',
        // Request the same JSON casing the TrainerRoad web app uses.
        // Both casings are parsed, but this keeps responses consistent.
        headers: {'TrainerRoad-JsonFormat': 'camel-case'},
      });
      if (response.ok) {
        return await response.json();
      }
      console.log(`Error fetching ${url}; status: ${response.status}`);
    } catch (error) {
      console.log(`Error fetching ${url}: `, error);
    }
  }
  throw new Error(`Error fetching workout details for ${workoutId}`);
}

/**
 * Retrieves the options from storage or returns default options.
 * @return {Promise<Object>} The options object.
 */
async function getOptions() {
  const defaultOptions = {
    rampConversion: 'none',
    ouConversion: 'strict',
    pinOutsideSession: false,
  };
  const storedOptions = await browser.storage.sync.get('options');
  const options = storedOptions.options || defaultOptions;
  const rampConversionValues = ['none', 'internal', 'all'];
  const ouConversionValues = ['strict', 'loose', 'none'];
  options.rampConversion = rampConversionValues.
      includes(options?.rampConversion) ?
        options.rampConversion : defaultOptions.rampConversion;
  options.ouConversion = ouConversionValues.
      includes(options?.ouConversion) ?
        options.ouConversion : defaultOptions.ouConversion;
  options.pinOutsideSession = options?.pinOutsideSession === true;
  options.careerWorkoutAction = sanitizeCareerWorkoutAction(
      options.careerWorkoutAction);
  return options;
}

function sanitizeCareerWorkoutAction(value) {
  return ['intervals', 'zwo', 'open'].includes(value) ? value : 'intervals';
}

/**
 * Returns the workout ID on a dedicated workout URL, or null otherwise.
 * The ID is the numeric portion of the last URL path segment; query
 * parameters and any name suffix are ignored.
 * @param {URL} url - The URL to check.
 * @return {string|null} - The workout ID.
 */
function getWorkoutId(url) {
  const match = url.pathname.match(
      /^\/app\/cycling\/workouts?\/(\d+)(?:-[^/]*)?\/?$/);
  return match?.[1] ?? null;
}

/**
 * Downloads the ZWO file for the current workout.
 * @return {Promise<void>} A promise that resolves when the ZWO file
 *                         is downloaded successfully.
 */
async function downloadZWO(button, resolveWorkout) {
  /**
   * Downloads a string as a file.
   * @param {string} content - The content string to be downloaded.
   * @param {string} filename - The name of the file to be downloaded.
   */
  function downloadStringAsFile(content, filename) {
    const blob = new Blob([content], {type: 'text/plain'});
    const url = URL.createObjectURL(blob);
    const downloadLink = document.createElement('a');

    downloadLink.href = url;
    downloadLink.download = filename;
    document.body.appendChild(downloadLink);

    downloadLink.click();

    document.body.removeChild(downloadLink);
    // Firefox may not have started the download yet when the click returns;
    // revoke the object URL only after the download has had time to begin.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }


  if (button.disabled) {
    return;
  }
  button.disabled = true;
  button.classList.add('processing');
  button.setAttribute('aria-busy', 'true');
  button.setAttribute('aria-label', 'Processing, please wait...');
  try {
    const [options, {workoutId}] = await Promise.all([
      getOptions(), resolveWorkout(),
    ]);
    const workoutDetails = await fetchWorkoutDetails(workoutId);
    const workout = workoutDetails?.workout ?? workoutDetails?.Workout;
    const zwiftWorkout = generateZwiftWorkout(workout, options);
    downloadStringAsFile(zwiftWorkout.content, zwiftWorkout.filename);
  } catch (error) {
    console.log('ZWO export failure: ', error);
  } finally {
    button.classList.remove('processing');
    button.removeAttribute('aria-busy');
    button.setAttribute('aria-label', ZWO_BUTTON_LABEL);
    button.disabled = false;
  }
}

/**
 * Returns the saved intervals.icu account, or null when not configured.
 * @return {Promise<Object|null>} - The intervals.icu account.
 */
async function getIntervalsAccount() {
  const stored = await browser.storage.sync.get('intervalsAccount');
  return stored.intervalsAccount || null;
}

/**
 * Returns the name of the workout shown on the current page. Only the
 * name is read here: the intervals.icu duplication check needs nothing
 * else from the page.
 * @return {string} - The workout name.
 */
function getWorkoutName() {
  const heading = document.querySelector('h1');
  const name = (heading?.textContent ||
      document.title.replace(/\s*-\s*TrainerRoad\s*$/, '')).trim();
  return name || 'Unnamed Workout';
}

const TRAINERROAD_API_BASE = 'https://www.trainerroad.com/app/api';

/**
 * Returns the day to schedule the workout on, as 'YYYY-MM-DD': the day of
 * the planned workout when the page comes from the TrainerRoad calendar,
 * otherwise the current day. Also returns the planned activity, so it can
 * be reused instead of being fetched again.
 * @return {Promise<Object>} - The target day and the planned activity (null
 *                             when the page is not from the calendar).
 */
async function getTargetDate(plannedActivityId, plannedActivity) {
  if (plannedActivityId && !plannedActivity) {
    try {
      plannedActivity = await fetchPlannedActivity(plannedActivityId);
    } catch (error) {
      console.log('Planned date lookup failed: ', error);
    }
  }
  const date = plannedActivity?.date ?? plannedActivity?.Date;
  const year = date?.year ?? date?.Year;
  const month = date?.month ?? date?.Month;
  const day = date?.day ?? date?.Day;
  if (year && month && day) {
    return {
      date: `${year}-${String(month).padStart(2, '0')}-` +
            `${String(day).padStart(2, '0')}`,
      plannedActivity,
    };
  }
  const today = new Date();
  return {
    date: `${today.getFullYear()}-${String(today.getMonth() + 1)
        .padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
    plannedActivity,
  };
}

/**
 * TrainerRoad planned activity type of an Outside session.
 * @type {number}
 */
const TR_OUTSIDE_TYPE = 1;

/**
 * TrainerRoad recommendation reason of a session selected by the athlete
 * rather than by TrainerRoad AI.
 * @type {number}
 */
const TR_ATHLETE_SELECTED_REASON = 37;

/**
 * Reads a cookie by name.
 * @param {string} name - The cookie name.
 * @return {string|null} - The decoded cookie value, or null when absent.
 */
function getCookie(name) {
  const prefix = `${name}=`;
  for (const cookie of document.cookie.split(';')) {
    const trimmed = cookie.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

/**
 * Calls a TrainerRoad API endpoint from the TrainerRoad page itself, so
 * the session cookies are sent along. State-changing requests carry the
 * same XSRF header as the requests of the TrainerRoad web app.
 * @param {string} path - The API path, starting with a slash.
 * @param {Object} [options] - Extra fetch options (method, body, ...).
 * @return {Promise<Response>} - The response.
 * @throws {Error} - If the request fails.
 */
async function trainerRoadFetch(path, options = {}) {
  const headers = {
    'TrainerRoad-JsonFormat': 'camel-case',
    ...(options.body ? {'Content-Type': 'application/json'} : {}),
    ...(options.headers || {}),
  };
  const xsrfToken = getCookie('XSRF-TOKEN');
  if (xsrfToken) {
    headers['X-XSRF-TOKEN'] = xsrfToken;
  }
  const response = await fetch(`${TRAINERROAD_API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers,
  });
  if (!response.ok) {
    throw new Error(`TrainerRoad ${path}: HTTP ${response.status}`);
  }
  return response;
}

/**
 * Fetches a planned activity of the TrainerRoad calendar.
 * @param {string} plannedActivityId - The planned activity ID.
 * @return {Promise<Object>} - The planned activity.
 */
async function fetchPlannedActivity(plannedActivityId) {
  const response = await trainerRoadFetch(
      `/calendar/plannedactivities/${plannedActivityId}`);
  return await response.json();
}

/**
 * Pins a planned activity of the TrainerRoad calendar. TrainerRoad AI does
 * not update pinned sessions.
 * @param {string} plannedActivityId - The planned activity ID.
 * @return {Promise<void>}
 */
async function pinPlannedActivity(plannedActivityId) {
  await trainerRoadFetch(
      `/calendar/plannedactivities/${plannedActivityId}/pin`, {
        method: 'PUT',
        body: JSON.stringify({pinned: true}),
      });
}

/**
 * Switches a planned activity to its TrainerRoad Outside version. An
 * activity that is already an Outside session is left alone.
 * @param {string} plannedActivityId - The planned activity ID.
 * @param {Object} plannedActivity - The planned activity.
 * @param {string} date - The day of the activity, as 'YYYY-MM-DD'.
 * @return {Promise<void>}
 */
async function setPlannedActivityOutside(plannedActivityId, plannedActivity,
    date) {
  const workout = plannedActivity.workout ?? plannedActivity.Workout;
  if (!workout || workout.isOutside === true || workout.IsOutside === true) {
    return;
  }
  const outsideWorkoutId =
      workout.outsideEquivalentId ?? workout.OutsideEquivalentId;
  if (!outsideWorkoutId) {
    throw new Error('The workout has no TrainerRoad Outside version');
  }
  await trainerRoadFetch(
      `/calendar/plannedactivities/${plannedActivityId}/workout`, {
        method: 'PUT',
        body: JSON.stringify({
          date: date,
          isManualComplete: plannedActivity.manuallyCompleted ??
              plannedActivity.ManuallyCompleted ?? false,
          recommendationReason: TR_ATHLETE_SELECTED_REASON,
          time: plannedActivity.timeOfDay ?? plannedActivity.TimeOfDay ?? null,
          type: TR_OUTSIDE_TYPE,
          workoutId: outsideWorkoutId,
        }),
      });
}

/**
 * Pins a planned activity and then switches it to the TrainerRoad Outside
 * version. The order matters: a pinned session is not reprogrammed by
 * TrainerRoad AI when it is switched to Outside.
 * @param {string} plannedActivityId - The planned activity ID.
 * @param {string} date - The day of the activity, as 'YYYY-MM-DD'.
 * @param {Object} [plannedActivity] - The already fetched planned activity.
 * @return {Promise<void>}
 */
async function pinAndSetOutside(plannedActivityId, date, plannedActivity) {
  const activity = plannedActivity ??
      await fetchPlannedActivity(plannedActivityId);
  await pinPlannedActivity(plannedActivityId);
  await setPlannedActivityOutside(plannedActivityId, activity, date);
}

/**
 * Transient status timers, scoped to each intervals button so navigation
 * while exporting cannot update another workout's button.
 */
const icuStatusTimers = new WeakMap();

/**
 * Constrains the text of the 'Add to intervals.icu' button: the text can
 * take the same width as the button, and is shortened with an ellipsis
 * where it would extend out of its container.
 * @param {HTMLElement} button - The intervals button.
 */
function fitIcuText(button) {
  const labelWidth = Number(button.dataset.labelWidth);
  if (!labelWidth) {
    return;
  }
  button.style.minWidth = `${labelWidth}px`;
  // The allowed container is the line below the workout action buttons.
  // The floating button keeps the maximum width set on it directly.
  const line = button.parentElement;
  const containerWidth = line && line !== document.body ?
      line.parentElement?.clientWidth : 0;
  if (containerWidth > 0) {
    button.style.maxWidth = `${containerWidth}px`;
  }
}

/**
 * Shows a transient status message on the 'Add to intervals.icu' button.
 * @param {HTMLElement} button - The intervals button.
 * @param {string} text - The message to show.
 */
function setIcuStatus(button, text) {
  button.textContent = text;
  button.title = text;
  button.setAttribute('aria-label', text);
  fitIcuText(button);
  clearTimeout(icuStatusTimers.get(button));
  icuStatusTimers.set(button, setTimeout(() => {
    if (!button.disabled) {
      button.removeAttribute('title');
      button.setAttribute('aria-label', ICU_BUTTON_LABEL);
      setButtonContent(button, ICU_BUTTON_LABEL, INTERVALS_ICON);
      fitIcuText(button);
    }
  }, 6000));
}

/**
 * Shows the final state of the 'Add to intervals.icu' button: the workout
 * has been added. The button becomes un-clickable and gray.
 * @param {HTMLElement} button - The intervals button.
 * @param {string} [label] - The final label to show.
 */
function setIcuDone(button, label = 'Workout added to intervals.icu') {
  setIcuStatus(button, label);
  button.disabled = true;
  button.style.color = 'gray';
}

/**
 * Adds the current workout to the configured folder of the intervals.icu
 * workout library and schedules it on the intervals.icu calendar for the
 * planned day. When a workout with the same name is already in the folder,
 * it is not copied again: the existing library workout is scheduled. When
 * the option is enabled, the TrainerRoad calendar session is pinned and
 * then switched to its Outside version.
 * @return {Promise<void>} A promise that resolves when the workout has
 *                         been added.
 */
async function addToIcu(button, resolveWorkout) {
  if (button.disabled) {
    return;
  }
  button.disabled = true;
  setIcuStatus(button, 'Adding to intervals.icu...');
  try {
    const account = await getIntervalsAccount();
    if (!account?.apiKey) {
      // Not connected: open the extension's configuration page.
      await browser.runtime.sendMessage({type: 'intervals.openConfig'});
      setIcuStatus(button, 'Configure the intervals.icu account first.');
      button.disabled = false;
      return;
    }
    const [options, context] = await Promise.all([getOptions(), resolveWorkout()]);
    const {workoutId: trainerRoadId, plannedActivityId} = context;
    const workoutFromDetails = async () => {
      const details = await fetchWorkoutDetails(trainerRoadId);
      return details?.workout ?? details?.Workout;
    };
    // Use the name supplied by the workout page or calendar session when
    // available, so a duplicate does not require downloading workout data.
    let workout;
    let name = context.name;
    if (!name) {
      workout = await workoutFromDetails();
      const details = workout?.details ?? workout?.Details;
      name = (details?.workoutName ?? details?.WorkoutName)?.trim();
      if (!name) {
        throw new Error('No workout name found');
      }
    }
    const {date, plannedActivity} = await getTargetDate(
        plannedActivityId, context.plannedActivity);
    let response = await browser.runtime.sendMessage(
        {type: 'intervals.findWorkout', name: name});
    if (!response?.ok) {
      throw new Error(response?.error || 'Workout lookup failed');
    }
    let workoutId = response.workoutId;
    let zwiftWorkout;
    if (!response.found) {
      // Not in the folder yet: fetch the full workout and upload it.
      workout ??= await workoutFromDetails();
      zwiftWorkout = generateZwiftWorkout(workout, options);
      response = await browser.runtime.sendMessage({
        type: 'intervals.uploadWorkout',
        name: name,
        filename: zwiftWorkout.filename,
        content: zwiftWorkout.content,
      });
      if (!response?.ok) {
        throw new Error(response?.error || 'Workout upload failed');
      }
      workoutId = response.workoutId;
    }
    const scheduleResponse = await browser.runtime.sendMessage({
      type: 'intervals.scheduleWorkout',
      workoutId: workoutId,
      name: name,
      date: date,
      // The event carries the workout file when the workout was just
      // generated; otherwise the background page exports the file of the
      // library workout.
      filename: zwiftWorkout?.filename,
      content: zwiftWorkout?.content,
    });
    if (!scheduleResponse?.ok) {
      throw new Error(scheduleResponse?.error || 'Workout scheduling failed');
    }
    // The TrainerRoad Outside switch can take many seconds, and TrainerRoad
    // recomputes the plan while it runs. Report the intervals.icu result
    // first, then update the TrainerRoad calendar in the background. Do not
    // update a session that was already scheduled.
    const updateTrainerRoad = options.pinOutsideSession && plannedActivityId &&
        scheduleResponse.status !== 'alreadyScheduled';
    setIcuDone(button, updateTrainerRoad ?
        'Workout added; updating TrainerRoad…' : undefined);
    if (updateTrainerRoad) {
      pinAndSetOutside(plannedActivityId, date, plannedActivity)
          .then(() => setIcuDone(button))
          .catch((error) => {
            console.log('TrainerRoad calendar update failure: ', error);
            setIcuStatus(button, 'Added to intervals.icu; TrainerRoad update failed.');
          });
    }
  } catch (error) {
    console.log('intervals.icu export failure: ', error);
    setIcuStatus(button, 'intervals.icu: error (see console)');
    button.disabled = false;
  }
}

/**
 * Returns the 'ZWO' button currently in the document, if any. Both the
 * button injected into the workout action buttons and the floating
 * fallback button are recognized.
 * @return {HTMLElement|null} - The ZWO button, or null if not present.
 */
function getZwoButton() {
  return document.getElementById('ZWO') ??
         document.getElementById('ZWO-fallback');
}

const ZWO_BUTTON_LABEL = 'Export .zwo';
const ICU_BUTTON_ID = 'ICU';
const ICU_BUTTON_LABEL = 'Add to intervals.icu';
const CAREER_CARD_SELECTOR = '[aria-labelledby="career-next-activity-heading"]';
const CAREER_NATIVE_HIDDEN = 'data-trtoa-career-native-hidden';
const PLANNED_ACTIVITY_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Download icon, for the export button.
const EXPORT_ICON =
    '<svg width="16" height="16" viewBox="0 0 48 48" ' +
    'xmlns="http://www.w3.org/2000/svg" aria-hidden="true" ' +
    'focusable="false"><path clip-rule="evenodd" fill-rule="evenodd" ' +
    'd="M24 4 34 14h-6v12h-8V14h-6ZM4 30h6v14H4Zm34 0h6v14h-6ZM10 38h28v6H10Z" ' +
    'fill="#1d1d1d"></path></svg>';

// Interval profile icon, for the intervals.icu button.
const INTERVALS_ICON =
    '<svg width="16" height="16" viewBox="0 0 48 48" ' +
    'xmlns="http://www.w3.org/2000/svg" aria-hidden="true" ' +
    'focusable="false"><path clip-rule="evenodd" fill-rule="evenodd" ' +
    'd="M24 2A22 22 0 1 0 24 46A22 22 0 1 0 24 2ZM24 5.5A18.5 18.5 0 1 1 ' +
    '24 42.5A18.5 18.5 0 1 1 24 5.5Z" fill="#1d1d1d"></path>' +
    '<path d="M10 26L15 26L19 15L24 36L29 10L33 26L38 26" fill="none" ' +
    'stroke="#1d1d1d" stroke-width="3.5" stroke-linecap="round" ' +
    'stroke-linejoin="round"></path></svg>';

function normalizeLabel(text) {
  return text.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Finds a workout action button to anchor and style the exports. TrainerRoad
 * generates its CSS classes, so use the label. If it can't be found (e.g. in
 * another language), the export buttons will float (see injectFallbackButton).
 */
function findAnchorButton() {
  const buttonLabels = ['Add to Calendar', 'Schedule',
                        'Add to Favorites', 'Open in App'];
  const documentButtons = Array.from(document.querySelectorAll('button'));
  for (const label of buttonLabels) {
    const button = documentButtons.find((candidate) =>
      !candidate.closest(CAREER_CARD_SELECTOR) &&
      normalizeLabel(candidate.textContent) === normalizeLabel(label));
    if (button) {
      return button;
    }
  }
  return null;
}

/**
 * Fills a button with an icon and a label, using the same inner markup as
 * the workout action buttons so the new buttons look like them.
 * @param {HTMLElement} button - The button to fill.
 * @param {string} label - The button label.
 * @param {string} iconSvg - The icon markup.
 * @param {HTMLElement} [referenceButton] - An action button whose icon
 *                          wrapper classes are copied.
 */
function setButtonContent(button, label, iconSvg, referenceButton) {
  button.textContent = '';
  const display = document.createElement('span');
  display.style.display = 'contents';
  const iconWrapper = document.createElement('span');
  const referenceWrapper = referenceButton?.querySelector('span span');
  if (referenceWrapper) {
    iconWrapper.className = referenceWrapper.className;
  }
  const icon = new DOMParser().parseFromString(iconSvg, 'image/svg+xml');
  iconWrapper.appendChild(document.importNode(icon.documentElement, true));
  display.appendChild(iconWrapper);
  display.appendChild(document.createTextNode(` ${label}`));
  button.appendChild(display);
}

/**
 * Creates an export button, styled like the native action when available.
 */
function createExportButton(action, resolveWorkout, referenceButton) {
  const isZwo = action === 'zwo';
  const label = isZwo ? ZWO_BUTTON_LABEL : ICU_BUTTON_LABEL;
  const button = document.createElement('button');
  button.type = 'button';
  setButtonContent(button, label, isZwo ? EXPORT_ICON : INTERVALS_ICON,
      referenceButton);
  if (referenceButton) {
    button.className = referenceButton.className;
  }
  button.setAttribute('aria-label', label);
  const run = isZwo ? downloadZWO : addToIcu;
  button.addEventListener('click', () => run(button, resolveWorkout));
  return button;
}

/**
 * Places the 'Add to intervals.icu' button below the workout action
 * buttons, or below the floating fallback button when that is in use.
 * @param {HTMLElement} [referenceButton] - An action button whose styling
 *                          is copied.
 */
function insertIcuButton(resolveWorkout, referenceButton) {
  if (document.getElementById(ICU_BUTTON_ID)) {
    return;
  }
  const button = createExportButton('intervals', resolveWorkout, referenceButton);
  button.id = ICU_BUTTON_ID;
  const zwoButton = document.getElementById('ZWO');
  if (zwoButton) {
    // A separate line below the workout action button row.
    const line = document.createElement('div');
    line.id = 'trtoa-workout-intervals-row';
    line.appendChild(button);
    const buttonRow = zwoButton.parentElement;
    buttonRow.parentNode.insertBefore(line, buttonRow.nextSibling);
    button.dataset.labelWidth = `${button.getBoundingClientRect().width}`;
    return;
  }
  // Floating fallback: stack below the floating ZWO button.
  button.style.cssText =
      'position:fixed;right:1.5rem;bottom:1.5rem;' +
      'z-index:2147483647;padding:0.5rem 1rem;border:1px solid #fc783a;' +
      'border-radius:5px;background-color:#fff;color:#fc783a;' +
      'font-weight:bold;cursor:pointer;' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' +
      'max-width:calc(100vw - 3rem);';
  const fallback = document.getElementById('ZWO-fallback');
  if (fallback) {
    fallback.style.bottom = '4.5rem';
  }
  document.body.appendChild(button);
  button.dataset.labelWidth = `${button.getBoundingClientRect().width}`;
}

/**
 * Adds an 'Export .zwo' button to the workout action buttons on a workout
 * page, along with the 'Add to intervals.icu' button below them. The
 * action buttons are located by their label (see findAnchorButton), and
 * the new buttons are styled like them. Because the labels are affected
 * by i18n and the page layout may change, floating buttons serve as a
 * last resort (see injectFallbackButton).
 * @return {boolean} Returns true if the ZWO button is in place,
 *                   otherwise false.
 */
function modifyWorkoutButtons(resolveWorkout) {
  if (document.getElementById('ZWO')) {
    // Already in place; the fallback button, if any, is obsolete.
    document.getElementById('ZWO-fallback')?.remove();
    if (!document.getElementById(ICU_BUTTON_ID)) {
      insertIcuButton(resolveWorkout, findAnchorButton());
    }
    return true;
  }
  const anchorButton = findAnchorButton();
  if (!anchorButton) {
    return false;
  }

  const zwoButton = createExportButton('zwo', resolveWorkout, anchorButton);
  zwoButton.id = 'ZWO';

  anchorButton.parentNode.insertBefore(zwoButton, anchorButton.nextSibling);
  document.getElementById('ZWO-fallback')?.remove();
  // The floating button pair, if any, is obsolete: place the intervals
  // button below the workout action button row.
  removeWorkoutIntervalsButton();
  insertIcuButton(resolveWorkout, anchorButton);
  return true;
}

/**
 * Adds a floating 'ZWO' button to the page. It is used when the workout
 * action buttons cannot be found, so that the export remains available
 * even after a TrainerRoad page redesign.
 */
function injectFallbackButton(resolveWorkout) {
  const zwoButton = createExportButton('zwo', resolveWorkout);
  zwoButton.id = 'ZWO-fallback';
  zwoButton.style.cssText =
      'position:fixed;right:1.5rem;bottom:1.5rem;' +
      'z-index:2147483647;padding:0.5rem 1rem;border:1px solid #fc783a;' +
      'border-radius:5px;background-color:#fff;color:#fc783a;' +
      'font-weight:bold;cursor:pointer;';
  document.body.appendChild(zwoButton);
  insertIcuButton(resolveWorkout);
}

function removeWorkoutIntervalsButton() {
  document.getElementById('trtoa-workout-intervals-row')?.remove();
  document.getElementById(ICU_BUTTON_ID)?.remove();
}

// TrainerRoad's Career card links to the planned-activity drawer rather
// than a cycling workout URL. Support both link forms without opening either.
function getCareerWorkoutTarget(link) {
  const url = new URL(link.href);
  if (url.origin !== location.origin) {
    return null;
  }
  const workoutId = getWorkoutId(url);
  const activity = url.pathname.match(
      /^\/app\/career\/[^/]+\/edit\/workout\/([^/]+)\/?$/);
  const pa = workoutId ? url.searchParams.get('pa') : activity?.[1];
  const plannedActivityId = PLANNED_ACTIVITY_ID.test(pa ?? '') ? pa : null;
  return workoutId || plannedActivityId ? {workoutId, plannedActivityId} : null;
}

async function resolveCareerWorkout(target) {
  if (target.workoutId) {
    return target;
  }
  const plannedActivity = await fetchPlannedActivity(target.plannedActivityId);
  const workout = plannedActivity?.workout ?? plannedActivity?.Workout;
  const workoutId = String(workout?.id ?? workout?.Id ?? '');
  if (!/^[1-9]\d*$/.test(workoutId)) {
    throw new Error('No TrainerRoad workout found for this calendar session');
  }
  return {
    ...target,
    workoutId,
    plannedActivity,
    name: (workout.name ?? workout.Name)?.trim(),
  };
}

let careerWorkoutAction;
let careerReplacement;

function updateCareerButton(onCareerPage) {
  if (!onCareerPage && !careerReplacement) {
    return;
  }
  const heading = onCareerPage && careerWorkoutAction &&
      careerWorkoutAction !== 'open' &&
      document.getElementById('career-next-activity-heading');
  const card = heading &&
      normalizeLabel(heading.textContent) === "today's workout" &&
      heading.closest(CAREER_CARD_SELECTOR);
  const native = card && [...card.querySelectorAll('button')].find((button) =>
    normalizeLabel(button.textContent) === 'open in app');
  const link = native && !native.disabled &&
      native.getAttribute('aria-busy') !== 'true' &&
      [...native.parentElement.querySelectorAll('a[href]')].find((anchor) =>
        normalizeLabel(anchor.textContent) === 'view details');
  const target = link && getCareerWorkoutTarget(link);
  const key = target && `${careerWorkoutAction}:${target.workoutId}:${target.plannedActivityId}`;
  if (key && careerReplacement?.key === key &&
      careerReplacement.native === native && careerReplacement.button.isConnected) {
    return;
  }
  if (careerReplacement) {
    careerReplacement.native.removeAttribute(CAREER_NATIVE_HIDDEN);
    careerReplacement.button.remove();
    careerReplacement = null;
  }
  if (target) {
    const button = createExportButton(careerWorkoutAction,
        () => resolveCareerWorkout(target), native);
    button.id = `trtoa-career-${careerWorkoutAction}`;
    native.after(button);
    native.setAttribute(CAREER_NATIVE_HIDDEN, '');
    careerReplacement = {key, native, button};
  }
}

let workoutPageKey = null;
let workoutFallbackTimer;

function updatePageButtons() {
  const url = new URL(location.href);
  const workoutId = getWorkoutId(url);
  const pa = url.searchParams.get('pa');
  const plannedActivityId = PLANNED_ACTIVITY_ID.test(pa ?? '') ? pa : null;
  const key = workoutId ? `${url.pathname}:${plannedActivityId}` : null;
  const resolveWorkout = () => ({
    workoutId,
    plannedActivityId,
    name: getWorkoutName(),
  });
  if (key !== workoutPageKey) {
    workoutPageKey = key;
    clearTimeout(workoutFallbackTimer);
    getZwoButton()?.remove();
    removeWorkoutIntervalsButton();
    if (key) {
      workoutFallbackTimer = setTimeout(() => {
        updatePageButtons();
        if (key === workoutPageKey && document.body && !getZwoButton()) {
          injectFallbackButton(resolveWorkout);
        }
      }, 10000);
    }
  }
  const onCareerPage = /^\/app\/career\/[^/]+(?:\/edit\/[^/]+\/[^/]+)?\/?$/
      .test(url.pathname);
  updateCareerButton(onCareerPage);
  if (key) {
    modifyWorkoutButtons(resolveWorkout);
  }
}

// The app can enter either route without a document load. MutationObserver
// already batches DOM changes, so the selected action can appear on the
// same render as the card, without a debounce delay or a network request.
new MutationObserver(updatePageButtons).observe(document, {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: ['href', 'disabled', 'aria-busy'],
});
window.addEventListener('popstate', updatePageButtons);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.options) {
    careerWorkoutAction = sanitizeCareerWorkoutAction(
        changes.options.newValue?.careerWorkoutAction);
    updatePageButtons();
  }
});
getOptions().then((options) => {
  careerWorkoutAction ??= options.careerWorkoutAction;
  updatePageButtons();
}, (error) => {
  console.log('Error reading options:', error);
  careerWorkoutAction ??= sanitizeCareerWorkoutAction();
  updatePageButtons();
});
updatePageButtons();
