// The app's config is app.json. This adds the update number (src/release.json, raised by the release script) to
// it, so every published update carries its number in its manifest (extra.updateNumber): the "New update
// downloaded" popup can say which update is waiting before it runs (src/messenger/release.ts). Nothing else
// changes. A missing or broken release.json leaves the config exactly as app.json says.
module.exports = ({config}) => {
  let updateNumber = null;
  try {
    const n = require('./src/release.json').updateNumber;
    if (Number.isInteger(n)) updateNumber = n;
  } catch (e) {}
  return {...config, extra: {...(config.extra || {}), updateNumber}};
};
