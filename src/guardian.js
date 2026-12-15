// Guardian: a calm watcher over the Log. It never acts alone except to lock Jini when something looks seriously wrong,
// and that lock is always the owner's to lift.

export async function scan({ journal, ledger, meter = null, now = () => new Date(), windowMin = 60, knownHosts = null }) {
  await journal.load();
  const since = now().getTime() - windowMin * 60000;
  const recent = journal.entries.filter((e) => new Date(e.ts).getTime() >= since);
  const findings = [];
  const add = (id, level, text) => findings.push({ id, level, text });

  const denied = recent.filter((e) => e.kind === 'tool.decision' && !e.data.allowed).length;
  if (denied >= 8) add('denial-spike', 'warn', `${denied} actions were blocked or denied in the last hour.`);
  const rejected = recent.filter((e) => e.kind === 'tool.rejected').length;
  if (rejected >= 10) add('rejection-burst', 'warn', `${rejected} invalid or unknown tool calls in the last hour. The model may be confused or tricked.`);
  const proposedExternal = recent.filter((e) => e.kind === 'tool.proposed' && e.data.risk === 'external').length;
  if (proposedExternal >= 15) add('external-burst', 'alert', `${proposedExternal} requests to send things off this device in the last hour.`);
  const errors = recent.filter((e) => e.kind === 'tool.error').length;
  if (errors >= 10) add('error-burst', 'warn', `${errors} tool errors in the last hour.`);
  const h = now().getHours();
  const night = recent.filter((e) => e.kind === 'tool.result' && e.data.name && (h >= 1 && h < 5)).length;
  if (night >= 20) add('off-hours', 'warn', `${night} actions ran in the middle of the night.`);

  if (ledger) {
    const known = knownHosts || (await ledger.knownHosts());
    const rows = (await ledger.rows()).filter((r) => new Date(r.ts).getTime() >= since);
    const fresh = [...new Set(rows.map((r) => r.host))].filter((x) => x && !(knownHosts && knownHosts.has(x)));
    if (knownHosts === null && known.size > 5 && fresh.length >= 5) add('new-hosts', 'warn', `Jini talked to ${fresh.length} different sites in the last hour.`);
    const out = rows.reduce((s, r) => s + r.bytesOut, 0);
    if (out > 2_000_000) add('big-upload', 'alert', `About ${(out / 1e6).toFixed(1)} MB was sent out in the last hour.`);
  }
  if (meter?.today) {
    try {
      const t = await meter.today();
      if (t && t.cost > 0 && t.limit && t.cost > t.limit * 0.9) add('spend-near-cap', 'warn', 'Spending is close to today\'s limit.');
    } catch { /* optional */ }
  }
  const chain = await journal.verify();
  if (chain && chain.ok === false) add('log-tampered', 'alert', 'The Log chain is broken. Someone or something changed it.');
  const level = findings.some((f) => f.level === 'alert') ? 'alert' : findings.length ? 'warn' : 'calm';
  return { level, findings, scannedEntries: recent.length };
}
