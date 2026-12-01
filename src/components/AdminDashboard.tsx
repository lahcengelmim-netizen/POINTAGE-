import React, { useState, useEffect } from 'react';
import { supabase } from '../services/supabaseClient';
import { useUser } from '../context/UserContext';

type DashboardRole = 'admin' | 'caporal' | 'caporal_contractuel' | 'caporal_contractuelles' | 'lecteur';

interface User {
  id: string;
  username: string;
  nom: string;
  role: DashboardRole;
  actif: boolean;
  company_id: string;
}

export const AdminDashboard: React.FC = () => {
  const { user } = useUser();
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [newUsername, setNewUsername] = useState('');
  const [newNom, setNewNom] = useState('');
  const [newRole, setNewRole] = useState<DashboardRole>('caporal');
  const [newPassword, setNewPassword] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (user?.company_id) {
      fetchUsers();
    }
  }, [user]);

  const fetchUsers = async () => {
    if (!user?.company_id) return;
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('company_id', user.company_id);
    if (error) {
      setFeedback({ type: 'error', text: `Erreur chargement profils : ${error.message}` });
    } else if (data) {
      setUsers(data as User[]);
    }
    setLoading(false);
  };

  const checkConfig = async () => {
    setFeedback(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setFeedback({ type: 'error', text: 'Session administrateur requise.' });
        return;
      }
      const response = await fetch('/api/sync-diagnostics', {
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          ...(user?.company_id ? { 'x-company-id': user.company_id } : {}),
        },
      });
      const data = await response.json();
      if (!response.ok || !data?.success) {
        setFeedback({ type: 'error', text: data?.error || `Erreur serveur HTTP ${response.status}` });
        return;
      }

      const frontendUrl = import.meta.env.VITE_SUPABASE_URL || '';
      const frontendId = frontendUrl ? new URL(frontendUrl).hostname.split('.')[0] : 'non-défini';
      const backendId = data.supabase?.projectId || 'non-défini';
      const match = backendId === frontendId;
      setFeedback({
        type: match ? 'success' : 'error',
        text: `Backend: ${backendId} | Frontend: ${frontendId} (${match ? 'Identiques' : 'Différents'}) | Tables absentes: ${(data.missingTables || []).length}`,
      });
    } catch {
      setFeedback({ type: 'error', text: 'Erreur de diagnostic serveur.' });
    }
  };

  const createUser = async () => {
    setFeedback(null);
    const trimmedUsername = newUsername.trim();
    if (!trimmedUsername || !newNom || !newPassword) {
      setFeedback({ type: 'error', text: 'Veuillez remplir tous les champs.' });
      return;
    }

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setFeedback({ type: 'error', text: 'Session administrateur requise.' });
        return;
      }

      const moduleAttribue =
        newRole === 'caporal_contractuel'
          ? 'caporal_contractuel'
          : newRole === 'caporal_contractuelles'
            ? 'contractuelles'
            : newRole === 'caporal'
              ? 'recolte'
              : 'all';

      const response = await fetch('/api/create-caporal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
          ...(user?.company_id ? { 'x-company-id': user.company_id } : {}),
        },
        body: JSON.stringify({
          username: trimmedUsername,
          nom: newNom,
          password: newPassword,
          role: newRole,
          module_attribue: moduleAttribue,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || `Erreur serveur HTTP ${response.status}`);
      }

      setFeedback({ type: 'success', text: 'Compte créé avec succès !' });
      setNewUsername('');
      setNewNom('');
      setNewPassword('');
      fetchUsers();
    } catch (err: any) {
      setFeedback({ type: 'error', text: `Erreur : ${err?.message || 'création impossible'}` });
    }
  };

  const toggleUserStatus = async (userId: string, currentStatus: boolean) => {
    setFeedback(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
            ...(user?.company_id ? { 'x-company-id': user.company_id } : {}),
          },
          body: JSON.stringify({ actif: !currentStatus }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          setFeedback({ type: 'error', text: data.error || `Erreur mise à jour statut HTTP ${res.status}` });
          return;
        }
        fetchUsers();
        return;
      }

      const { error } = await supabase.from('profiles').update({ actif: !currentStatus }).eq('id', userId);
      if (error) {
        setFeedback({ type: 'error', text: `Erreur mise à jour : ${error.message}` });
        return;
      }
      fetchUsers();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur mise à jour statut.' });
    }
  };

  if (loading) return <div>Chargement...</div>;

  return (
    <div className="p-4 space-y-4">
      <div className="bg-gray-100 p-4 rounded flex justify-between items-center">
        <h2 className="text-xl font-bold">Administration des Comptes</h2>
        <button type="button" onClick={checkConfig} className="bg-yellow-600 text-white px-4 py-2 rounded font-bold text-xs cursor-pointer">
          Vérifier la configuration
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg text-xs font-bold border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : 'bg-red-50 border-red-300 text-red-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="bg-gray-100 p-4 rounded">
        <h3 className="font-bold mb-2">Créer un nouveau compte</h3>
        <input className="border p-2 mr-2" placeholder="Username" value={newUsername} onChange={e => setNewUsername(e.target.value)} />
        <input className="border p-2 mr-2" placeholder="Nom" value={newNom} onChange={e => setNewNom(e.target.value)} />
        <input className="border p-2 mr-2" type="password" placeholder="Mot de passe" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
        <select className="border p-2 mr-2" value={newRole} onChange={e => setNewRole(e.target.value as DashboardRole)}>
          <option value="caporal">Caporal Récolte</option>
          <option value="caporal_contractuel">Caporal Contractuel</option>
          <option value="caporal_contractuelles">Caporal Contractuelles</option>
          <option value="lecteur">Lecteur (Lecture seule)</option>
          <option value="admin">Admin</option>
        </select>
        <button type="button" onClick={createUser} className="bg-green-600 text-white px-4 py-2 rounded font-bold cursor-pointer">
          Créer
        </button>
      </div>

      <table className="min-w-full bg-white">
        <thead>
          <tr>
            <th className="py-2">Username</th>
            <th className="py-2">Nom</th>
            <th className="py-2">Rôle</th>
            <th className="py-2">Actif</th>
            <th className="py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {users.map(u => (
            <tr key={u.id}>
              <td className="py-2">{u.username}</td>
              <td className="py-2">{u.nom}</td>
              <td className="py-2">{u.role}</td>
              <td className="py-2">{u.actif ? 'Oui' : 'Non'}</td>
              <td className="py-2">
                <button
                  type="button"
                  onClick={() => toggleUserStatus(u.id, u.actif)}
                  className="bg-blue-600 text-white px-2 py-1 rounded text-xs font-bold cursor-pointer"
                >
                  {u.actif ? 'Désactiver' : 'Activer'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
