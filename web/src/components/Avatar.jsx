const COLORS = ['#e07a5f', '#3d85c6', '#5b9a7d', '#d9932b', '#8e5bd6', '#00968f', '#c9434f', '#5f8d3e'];

export default function Avatar({ user, size = 36 }) {
  const name = user?.displayName || user?.username || '?';
  let hash = 0;
  for (const ch of user?.username ?? name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <div className="avatar" style={{ width: size, height: size, background: COLORS[hash % COLORS.length] }}>
      {name[0].toUpperCase()}
    </div>
  );
}
