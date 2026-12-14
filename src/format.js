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
    default:
      return JSON.stringify(data);
  }
}
