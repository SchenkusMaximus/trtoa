/**
 * intervals.js
 *
 * Handles the intervals.icu account configuration page.
 * The account is a personal intervals.icu API key plus the workout folder
 * of the intervals.icu workout library where workouts are saved. Account
 * details are stored in the browser's synchronized storage.
 */


const ID = {
  apiKey: 'apiKey',
  folder: 'folder',
  testButton: 'test',
  addButton: 'add',
  status: 'status',
};

/**
 * True after a successful 'Test'; 'Add' is only enabled then.
 * @type {boolean}
 */
let accountIsValid = false;


/**
 * Shows a status message on the page.
 * @param {string} text - The message to show.
 */
function showStatus(text) {
  document.getElementById(ID.status).textContent = text;
}

/**
 * Builds the option elements for the workout folder menu.
 * @param {Array} folders - The folders of the intervals.icu library.
 * @param {number|string} [selectedId] - The folder id to select.
 */
function fillFolderMenu(folders, selectedId) {
  const select = document.getElementById(ID.folder);
  select.textContent = '';
  for (const folder of folders) {
    const option = document.createElement('option');
    option.value = folder.id;
    option.textContent = folder.type === 'PLAN' ?
        `${folder.name} (plan)` : folder.name;
    select.appendChild(option);
  }
  if (selectedId !== undefined && selectedId !== null) {
    select.value = selectedId;
  }
  select.disabled = folders.length === 0;
}

/**
 * Reads the account details from the form.
 * @return {Object} - The account object.
 */
function accountFromForm() {
  const select = document.getElementById(ID.folder);
  const selectedOption = select.options[select.selectedIndex];
  return {
    apiKey: document.getElementById(ID.apiKey).value.trim(),
    folderId: Number(select.value),
    folderName: selectedOption ? selectedOption.textContent : '',
  };
}

/**
 * Saves the account details from the form to storage.
 */
async function addAccount() {
  const account = accountFromForm();
  if (!accountIsValid || !account.apiKey || !account.folderId) {
    showStatus('Test the account and choose a workout folder first.');
    return;
  }
  try {
    await browser.storage.sync.set({intervalsAccount: account});
    showStatus(`Account added. Workouts will be saved in ` +
               `"${account.folderName}".`);
  } catch (error) {
    showStatus(`Could not save the account: ${error.message}`);
  }
}

/**
 * Tests the API key from the form and fills the workout folder menu.
 */
async function testAccount() {
  const apiKey = document.getElementById(ID.apiKey).value.trim();
  accountIsValid = false;
  document.getElementById(ID.addButton).disabled = true;
  if (!apiKey) {
    showStatus('Enter an API key first.');
    return;
  }
  showStatus('Testing...');
  const response = await browser.runtime.sendMessage(
      {type: 'intervals.testAccount', apiKey: apiKey});
  if (!response?.ok) {
    showStatus(`The account is not valid: ${response?.error}`);
    return;
  }
  const folders = response.folders;
  if (folders.length === 0) {
    showStatus('The account is valid, but its workout library has no folder.');
    return;
  }
  accountIsValid = true;
  document.getElementById(ID.addButton).disabled = false;
  fillFolderMenu(folders);
  showStatus('The account is valid. Choose a workout folder and click Add.');
}

/**
 * Restores the saved account, if any.
 */
async function restoreAccount() {
  try {
    const stored = await browser.storage.sync.get('intervalsAccount');
    const account = stored.intervalsAccount;
    if (!account?.apiKey) {
      return;
    }
    document.getElementById(ID.apiKey).value = account.apiKey;
    fillFolderMenu([{
      id: account.folderId,
      name: account.folderName,
      type: 'FOLDER',
    }], account.folderId);
    showStatus(`Account added. Workouts will be saved in ` +
               `"${account.folderName}". Click Test to verify or change it.`);
  } catch (error) {
    showStatus(`Could not read the saved account: ${error.message}`);
  }
}

/**
 * Initializes the configuration page.
 */
function init() {
  document.addEventListener('DOMContentLoaded', restoreAccount);
  document.getElementById(ID.testButton)
      .addEventListener('click', testAccount);
  document.getElementById(ID.addButton).addEventListener('click', addAccount);
  // A changed API key invalidates the previous test.
  document.getElementById(ID.apiKey).addEventListener('input', () => {
    accountIsValid = false;
    document.getElementById(ID.addButton).disabled = true;
  });
}

init();
