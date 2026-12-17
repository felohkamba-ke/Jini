// Wires the optional power tools into the engine from the owner's saved Core settings.
// Nothing here is on until the owner sets it up: no folders means no file tools, no domains means no browser, and so on.

import { fsTools } from './fs-tools.js';
import { docTools } from './doc-tools.js';
import { devTools } from './dev-tools.js';
import { createBrowser, playwrightDriver } from './browser.js';
import { createVoice } from './voice.js';
import { DeviceBridge } from '../src/device.js';
import { CallPolicy, Twilio, phoneTools } from './telephony.js';

export const DEFAULT_CONFIG = {
  folders: {},            // { name: '/absolute/path' }
  browserDomains: [],     // sites Jini may open
  hooks: {},              // { id: { secret, action } }  (secret stored here is the webhook signing secret)
  telegram: { ownerIds: [] },
  whatsapp: { ownerNumbers: [], phoneNumberId: '' },
  device: { enabled: false },
  voice: {},              // { stt: { cmd, args, model }, tts: { cmd, args, voice } }
  twilio: { accountSid: '', from: '', ownerName: 'the owner', ownerNumber: '', essential: [], blocked: [], recording: false },
  update: { releaseUrl: '', publicKey: '' },
  digest: { enabled: false, morningAt: '07:30', eveningAt: '18:00' }, // Jini speaks first: a morning brief and an evening check (opt in)
  quiet: null,            // { from: '22:00', to: '06:00' }
};

const SOURCES = ['ext:fs', 'ext:doc', 'ext:dev', 'ext:browser', 'ext:phone', 'ext:device'];

export async function applyExtras({ engine, store, fetchImpl, config, deviceTransport, trashDir, deps = {} }) {
  for (const s of SOURCES) engine.toolbox.removeSource(s);
  engine.toolbox.undoHandlers = engine.toolbox.undoHandlers.filter((h) => !h.ext);
  const out = { fs: null, voice: createVoice({ runCommand: deps.runCommand, config: config.voice || {} }), bridge: null, browser: null, policy: null, twilio: null, closeBrowser: async () => {} };
  const tag = (tools, source) => tools.map((t) => ({ ...t, source }));

  if (Object.keys(config.folders || {}).length) {
    out.fs = fsTools({ roots: config.folders, trashDir });
    engine.toolbox.add(tag(out.fs.tools, 'ext:fs'));
    engine.toolbox.add(tag(docTools({ files: out.fs }), 'ext:doc'));
    engine.toolbox.add(tag(devTools({ files: out.fs }), 'ext:dev'));
    const h = (u) => out.fs.applyFsUndo(u); h.ext = true;
    engine.toolbox.undoHandlers.push(h);
  }
  if ((config.browserDomains || []).length) {
    let driver = null;
    const lazy = {
      async open(u) { driver ||= await (deps.browserDriver ? deps.browserDriver() : playwrightDriver()); return driver.open(u); },
      currentUrl: async () => driver?.currentUrl(), text: async () => driver.text(), click: async (s) => driver.click(s),
      fieldInfo: async (s) => driver.fieldInfo?.(s), type: async (s, t) => driver.type(s, t), screenshot: async () => driver.screenshot(),
      async close() { if (driver) { await driver.close(); driver = null; } },
    };
    out.browser = createBrowser({ driver: lazy, allowDomains: config.browserDomains });
    out.closeBrowser = () => lazy.close();
    engine.toolbox.add(tag(out.browser.tools, 'ext:browser'));
  }
  const tw = config.twilio || {};
  out.policy = new CallPolicy({ essential: tw.essential || [], blocked: tw.blocked || [], ownerName: tw.ownerName || 'the owner', recording: !!tw.recording });
  out.policy.ownerNumber = tw.ownerNumber || '';
  if (tw.accountSid && tw.from) {
    out.twilio = new Twilio({ accountSid: tw.accountSid, from: tw.from, fetchImpl, getAuthToken: async () => (await store.get('secret:twilio')) || '' });
    engine.toolbox.add(tag(phoneTools({ twilio: out.twilio, policy: out.policy }), 'ext:phone'));
  }
  out.bridge = new DeviceBridge({ transport: deviceTransport, enabled: !!config.device?.enabled });
  engine.toolbox.add(tag(out.bridge.tools(), 'ext:device'));
  return out;
}
