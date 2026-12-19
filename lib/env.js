// The app was first called PostForge. Settings saved under the old POSTFORGE_ names keep working.
for (const [k, v] of Object.entries(process.env)) {
  if (!k.startsWith('POSTFORGE_')) continue;
  const name = 'POSTACROSS_' + k.slice('POSTFORGE_'.length);
  if (process.env[name] === undefined) process.env[name] = v;
}
