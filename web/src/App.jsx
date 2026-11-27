import { useCallback, useEffect, useState } from 'react';
import { api, session } from './api.js';
import AuthScreen from './components/AuthScreen.jsx';
import Workspace from './components/Workspace.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(session.token));

  useEffect(() => {
    if (!session.token) return;
    api
      .me()
      .then(setUser)
      .catch((err) => {
        if (err.status === 401) session.clear();
      })
      .finally(() => setChecking(false));
  }, []);

  const logout = useCallback(() => {
    session.clear();
    setUser(null);
  }, []);

  if (checking) return <div className="splash">Loading Relay…</div>;
  return user ? <Workspace user={user} onLogout={logout} /> : <AuthScreen onAuth={setUser} />;
}
