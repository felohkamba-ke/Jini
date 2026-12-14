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
    default:
      return data && typeof data.text === 'string' ? data.text.slice(0, 1500) : JSON.stringify(data);
  }
}
