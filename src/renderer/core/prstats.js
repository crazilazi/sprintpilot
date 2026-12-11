// Roll-ups of the sprint's pull requests: created in the sprint's dates, split
// into merged / open / abandoned, per person and per repository.
const part = (pr) => (pr.status === 'completed' ? 0 : pr.status === 'active' ? 1 : 2);

export function prLeaderboard(prs) {
  const map = new Map();
  for (const p of prs) {
    if (!p.inWindow || !p.author) continue;
    const k = p.author.uniqueName;
    if (!map.has(k)) map.set(k, { user: p.author, parts: [0, 0, 0], total: 0 });
    const r = map.get(k);
    r.parts[part(p)]++;
    r.total++;
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.user.name.localeCompare(b.user.name));
}

/** The same split, per repository. */
export function prByRepo(prs) {
  const map = new Map();
  for (const p of prs) {
    if (!p.inWindow) continue;
    const k = p.repo || 'Unknown repository';
    if (!map.has(k)) map.set(k, { label: k, parts: [0, 0, 0], total: 0, people: new Set() });
    const r = map.get(k);
    r.parts[part(p)]++;
    r.total++;
    if (p.author) r.people.add(p.author.uniqueName);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}
