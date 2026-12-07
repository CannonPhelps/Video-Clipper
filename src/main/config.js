const Store = require('electron-store');

const store = new Store({
  defaults: {
    openrouterApiKey: '',
    model: 'google/gemini-3.5-flash-lite',
    clipsFolder: '',
  },
});

module.exports = store;
