// Turns raw tool results into short plain sentences.
// Used by the offline mode and by skills, so they work with no AI model at all.

const bullet = (lines) => lines.map((l) => `• ${l}`).join('\n');

export function formatResult(name, data) {
  if (data && data.error) return `I could not do that: ${data.error}`;
  if (data && data.denied) return 'Okay, I did not do that.';
  switch (name) {
    case 'remember':
      return `Saved to memory [${data.id}].`;
    case 'recall':
      return data.length
        ? 'Here is what I have:\n' + bullet(data.map((m) => `[${m.id}] ${m.text}`))
        : 'I have nothing saved that matches.';
    case 'correct_memory':
      return `Updated [${data.id}]. It used to say: "${data.was}". You can undo it from the Log.`;
    case 'forget':
      return `Forgot [${data.id}]. You can undo it from the Log.`;
    case 'note_add':
      return `Note saved: "${data.title}".`;
    case 'note_search':
      return data.length
        ? 'Matching notes:\n' + bullet(data.map((n) => `${n.title}${n.preview ? ' — ' + n.preview : ''}`))
        : 'No notes match that.';
    case 'task_add':
      return `Task added: ${data.title}${data.due ? ' (' + data.due + ')' : ''}.`;
    case 'task_list':
      return data.length
        ? 'Tasks:\n' + bullet(data.map((t) => `${t.title}${t.due ? ' — ' + t.due : ''}${t.status === 'done' ? ' (done)' : ''}`))
        : 'No tasks to show.';
    case 'task_done':
      return `Marked done: ${data.title}.`;
    case 'time_now':
      return `It is ${data.local}.`;
    case 'calc':
      return `${data.expression} = ${data.value}`;
    case 'web_fetch':
      return `Read ${data.url} (status ${data.status}):\n${String(data.text).slice(0, 500)}`;
    case 'file_write':
      return `${data.replaced ? 'Replaced' : 'Created'} file ${data.path} (${data.chars} characters).`;
    case 'file_read':
      return `${data.path}:\n${String(data.content).slice(0, 800)}`;
    case 'file_list':
      return data.length ? 'Files:\n' + bullet(data.map((x) => `${x.path} (${x.chars} characters)`)) : 'No files yet.';
    case 'file_delete':
      return `Deleted file ${data.path}. You can undo it from the Log.`;
    case 'run_code':
      return [data.output && `Result: ${data.output}`, data.logs && `Printed:\n${data.logs}`].filter(Boolean).join('\n') || 'The code ran and returned nothing.';
    case 'web_search':
      return data.hits.length ? 'Found:\n' + bullet(data.hits.map((h) => `${h.title} - ${h.url}${h.snippet ? ' - ' + h.snippet : ''}`)) : 'Nothing found.';
    case 'life_brief': return String(data).slice(0, 3000);
    case 'plan_day': return data.text.slice(0, 3000);
    case 'plan_week': return 'Next 7 days:\n' + bullet(data.map((d) => `${d.day} ${d.date}: ${d.events} event${d.events === 1 ? '' : 's'}, ${d.plannedHours} h planned${d.unscheduled ? `, ${d.unscheduled} do not fit` : ''}`));
    case 'money_add': return `Recorded ${data.kind}: ${data.amount} (${data.category}) on ${data.date}. You can undo it from the Log.`;
    case 'money_summary': return `${data.month}: in ${data.income}, out ${data.spent}, left ${data.left} ${data.currency}.` + (data.byCategory.length ? '\nBiggest: ' + data.byCategory.slice(0, 3).map((c) => `${c.category} ${c.amount}`).join(', ') + '.' : '') + data.budgets.filter((b) => b.state !== 'ok').map((b) => `\nBudget ${b.category}: ${b.percent}% used.`).join('') + (data.projectedMonthSpend ? `\nAt this pace you will spend about ${data.projectedMonthSpend} this month.` : '');
    case 'debt_list': return `You owe ${data.iOweTotal} ${data.currency}; owed to you ${data.theyOweTotal} ${data.currency}.` + [...data.iOwe.map((d) => `\nYou owe ${d.who}: ${d.left}`), ...data.theyOwe.map((d) => `\n${d.who} owes you: ${d.left}${d.late ? ' (late)' : ''}`)].join('');
    case 'promise_add': return `Noted${data.who ? ' for ' + data.who : ''}: ${data.text}${data.due ? ' (due ' + data.due + ')' : ''}.`;
    case 'promise_list': return data.length ? 'Open promises:\n' + bullet(data.map((c) => c.text)) : 'No open promises.';
    case 'habit_status': return data.length ? 'Habits:\n' + bullet(data.map((h) => `${h.name}: streak ${h.current} (best ${h.best}), ${h.last7} of the last 7 days${h.doneToday ? ', done today' : ''}`)) : 'No habits yet.';
    case 'card_review': return data.length ? 'Cards due:\n' + bullet(data.map((c) => `[${c.id}] ${c.front}`)) + '\nAsk me for an answer by id, then grade it.' : 'No cards due. Nice.';
    case 'convert_units': return `${data.value} ${data.from} = ${data.result} ${data.to}`;
    case 'tyre_size': return `${data.widthMm}/${data.aspectPercent}R${data.rimInch}: overall diameter ${data.diameterMm} mm, circumference ${data.circumferenceMm} mm, ${data.revsPerKm} revs per km.\n${data.working}`;
    case 'vehicle_speed': return `${data.kmh} km/h (${data.mph} mph).\n${data.working}`;
    case 'engine_power': return (data.powerKw !== undefined ? `${data.powerKw} kW = ${data.ps} PS = ${data.hp} hp.` : `${data.torqueNm} Nm (${data.lbft} lb-ft).`) + '\n' + data.working;
    case 'stopping_distance': return `Stopping needs about ${data.totalM} m (${data.reactionM} m reacting + ${data.brakingM} m braking).\n${data.working}`;
    case 'research_brief': return data.text;
    default:
      return typeof data === 'string' ? data.slice(0, 3000) : data && typeof data.text === 'string' ? data.text.slice(0, 1500) : JSON.stringify(data);
  }
}
