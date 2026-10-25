/**
 * Background event page for the intervals.icu integration.
 *
 * All intervals.icu requests are made from here: in Firefox Manifest V3,
 * content scripts cannot make cross-origin requests, so the content script
 * and the configuration page ask this page to call the API on their behalf.
 *
 * The account is a personal intervals.icu API key (HTTP Basic auth with
 * 'API_KEY' as the user name). The athlete id '0' resolves to the athlete
 * owning the key.
 */


const API_BASE = 'https://intervals.icu/api/v1';


/**
 * Reads the saved intervals.icu account from storage.
 * @return {Promise<Object|null>} The account, or null when not configured.
 */
async function getAccount() {
  const stored = await browser.storage.sync.get('intervalsAccount');
  return stored.intervalsAccount || null;
}

/**
 * Calls an intervals.icu API endpoint with the given API key.
 * @param {string} apiKey - The intervals.icu API key.
 * @param {string} path - The API path, e.g. '/athlete/0/workouts'.
 * @param {Object} [options] - Extra fetch options (method, body, ...).
 * @return {Promise<Object>} - The API response.
 * @throws {Error} - If the request fails.
 */
async function apiFetch(apiKey, path, options = {}) {
  const headers = {
    'Authorization': `Basic ${btoa(`API_KEY:${apiKey}`)}`,
    ...(options.body ? {'Content-Type': 'application/json'} : {}),
    ...(options.headers || {}),
  };
  const response = await fetch(`${API_BASE}${path}`, {...options, headers});
  if (!response.ok) {
    throw new Error(`intervals.icu ${path}: HTTP ${response.status}`);
  }
  return response;
}

/**
 * Calls an intervals.icu API endpoint and parses its JSON response.
 * @param {string} apiKey - The intervals.icu API key.
 * @param {string} path - The API path, e.g. '/athlete/0/workouts'.
 * @param {Object} [options] - Extra fetch options (method, body, ...).
 * @return {Promise<Object>} - The parsed JSON response.
 * @throws {Error} - If the request fails.
 */
async function apiCall(apiKey, path, options = {}) {
  return await (await apiFetch(apiKey, path, options)).json();
}

/**
 * Calls an intervals.icu API endpoint that returns a file body.
 * @param {string} apiKey - The intervals.icu API key.
 * @param {string} path - The API path.
 * @param {Object} [options] - Extra fetch options (method, body, ...).
 * @return {Promise<string>} - The file contents.
 * @throws {Error} - If the request fails.
 */
async function apiCallFile(apiKey, path, options = {}) {
  return await (await apiFetch(apiKey, path, options)).text();
}

/**
 * Calls an intervals.icu API endpoint with the saved account's API key.
 * @param {string} path - The API path.
 * @param {Object} [options] - Extra fetch options.
 * @return {Promise<Object>} - The parsed JSON response.
 * @throws {Error} - If no account is configured or the request fails.
 */
async function accountCall(path, options = {}) {
  const account = await getAccount();
  if (!account?.apiKey) {
    throw new Error('No intervals.icu account configured');
  }
  return apiCall(account.apiKey, path, options);
}

/**
 * Tests an intervals.icu API key and lists the workout folders of its
 * library. Used by the 'Test' button on the configuration page.
 * @param {string} apiKey - The API key to test.
 * @return {Promise<Object>} - The folders of the workout library.
 */
async function testAccount(apiKey) {
  const folders = await apiCall(apiKey, '/athlete/0/folders');
  return {
    folders: folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      type: folder.type,
    })),
  };
}

/**
 * Looks for a workout with the given name in the configured folder of the
 * workout library. Only workout names are fetched, never workout content.
 * @param {string} name - The workout name to look for.
 * @return {Promise<Object>} - Whether the workout exists and its id.
 */
async function findWorkout(name) {
  const account = await getAccount();
  const workouts = await accountCall('/athlete/0/workouts');
  const wanted = name.trim().toLowerCase();
  const match = workouts.find((workout) =>
    workout.folder_id === account.folderId &&
    (workout.name || '').trim().toLowerCase() === wanted);
  return {found: !!match, workoutId: match?.id};
}

/**
 * Adds a workout to the configured folder of the workout library.
 * @param {string} name - The workout name.
 * @param {string} filename - The name of the workout file.
 * @param {string} content - The workout file contents (.zwo XML).
 * @return {Promise<Object>} - The id of the new library workout.
 */
async function uploadWorkout(name, filename, content) {
  const account = await getAccount();
  const workout = await accountCall('/athlete/0/workouts', {
    method: 'POST',
    body: JSON.stringify({
      folder_id: account.folderId,
      name: name,
      type: 'Ride',
      filename: filename,
      file_contents: content,
    }),
  });
  return {workoutId: workout.id};
}

/**
 * Exports a workout of the workout library as .zwo file contents. Used to
 * give calendar events their workout without copying the workout again.
 * @param {number} workoutId - The library workout id.
 * @return {Promise<string>} - The .zwo file contents.
 */
async function exportLibraryWorkout(workoutId) {
  const account = await getAccount();
  const workout = await accountCall(`/athlete/0/workouts/${workoutId}`);
  return await apiCallFile(account.apiKey, '/athlete/0/download-workout.zwo', {
    method: 'POST',
    body: JSON.stringify(workout),
  });
}

/**
 * Schedules a library workout on the intervals.icu calendar. The event is
 * linked to the library workout (plan folder/workout) and carries the
 * workout file, so it is not empty. When no file is given, the file of the
 * library workout is used: the workout is not copied again. An event for
 * the same workout on the same day is not duplicated.
 * @param {number} workoutId - The library workout id.
 * @param {string} name - The workout name.
 * @param {string} date - The day to schedule, as 'YYYY-MM-DD'.
 * @param {string} [filename] - The name of the workout file.
 * @param {string} [content] - The workout file contents (.zwo XML).
 * @return {Promise<Object>} - The scheduling status.
 */
async function scheduleWorkout(workoutId, name, date, filename, content) {
  const account = await getAccount();
  const events = await accountCall(
      `/athlete/0/events?oldest=${date}&newest=${date}`);
  const wanted = name.trim().toLowerCase();
  const existing = events.find((event) =>
    event.plan_workout_id === workoutId ||
    (event.name || '').trim().toLowerCase() === wanted);
  if (existing) {
    return {status: 'alreadyScheduled', eventId: existing.id};
  }
  const file = content !== undefined ?
      {filename: filename, content: content} :
      {
        filename: `${name}.zwo`,
        content: await exportLibraryWorkout(workoutId),
      };
  const event = await accountCall('/athlete/0/events?upsertOnUid=false', {
    method: 'POST',
    body: JSON.stringify({
      category: 'WORKOUT',
      type: 'Ride',
      name: name,
      start_date_local: `${date}T00:00:00`,
      plan_folder_id: account.folderId,
      plan_workout_id: workoutId,
      filename: file.filename,
      file_contents: file.content,
    }),
  });
  return {status: 'created', eventId: event.id};
}

/**
 * Opens the extension's intervals.icu configuration page.
 */
async function openConfigPage() {
  await browser.tabs.create({url: browser.runtime.getURL('intervals.html')});
}


/**
 * Handles messages from the content script and the configuration page.
 * @param {Object} message - The message.
 * @return {Promise<Object>} - The response.
 */
async function handleMessage(message) {
  try {
    switch (message.type) {
      case 'intervals.testAccount':
        return {ok: true, ...(await testAccount(message.apiKey))};
      case 'intervals.findWorkout':
        return {ok: true, ...(await findWorkout(message.name))};
      case 'intervals.uploadWorkout':
        return {
          ok: true,
          ...(await uploadWorkout(message.name, message.filename,
              message.content)),
        };
      case 'intervals.scheduleWorkout':
        return {
          ok: true,
          ...(await scheduleWorkout(message.workoutId, message.name,
              message.date, message.filename, message.content)),
        };
      case 'intervals.openConfig':
        await openConfigPage();
        return {ok: true};
      default:
        return {ok: false, error: `Unknown message: ${message.type}`};
    }
  } catch (error) {
    console.log('intervals.icu request failed: ', error);
    return {ok: false, error: error.message};
  }
}

browser.runtime.onMessage.addListener((message) => handleMessage(message));
