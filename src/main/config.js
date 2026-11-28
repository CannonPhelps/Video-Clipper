const Store = require('electron-store');

const store = new Store({
  defaults: {
    openrouterApiKey: '',
    model: 'google/gemini-2.5-flash',
    clipsFolder: '',
  },
});

module.exports = store;
