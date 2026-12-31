'use client';

import { useState, useEffect } from 'react';
import { useToast } from '../shared/Toast';
import { useUser } from '../../context/UserContext';
import { Chip, xpBtn, xpFont, XP_BTN } from '../shared/xpTheme';
import { AvatarFrame } from '@bryanadamg/terras-ui/components/Sidebar';
import { BROWSER_TONES } from '../shared/columnBrowser';
import PixelAvatar from '../shared/PixelAvatar';
import { resolveRecipe } from '../shared/avatarRecipe';
import { field as xpInput, BTN_TONES } from '@bryanadamg/terras-ui/styles';
import { FieldLabel } from '@bryanadamg/terras-ui/components/Field';
import { settingsActions, settingsGrid, settingsHint } from './settingsStyles';
import AvatarPicker from '../shared/AvatarPicker';
import { useData } from '../../context/DataContext';
import { API_BASE } from '../shared/apiBase';
import { DetailSection } from '@bryanadamg/terras-ui/components/MasterDetail';

/**
 * The signed-in user's own account, as two sections of the General tab with a
 * save each. They were one form with one "Save Account" under both, so fixing a
 * typo in your name also re-sent whatever sat in the password fields — and the
 * button read as "save password" from wherever you were looking.
 */

/** PUT the signed-in user's own record; true on success. */
function useSaveSelf() {
    const { authFetch } = useData();
    const { showToast } = useToast();
    const { currentUser, setCurrentUser } = useUser();
    return async (payload: Record<string, unknown>, okMessage: string): Promise<boolean> => {
        if (!currentUser) return false;
        try {
            const res = await authFetch(`${API_BASE}/users/${currentUser.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('access_token')}` },
                body: JSON.stringify(payload),
            });
            if (res.ok) {
                setCurrentUser(await res.json());
                showToast(okMessage, 'success');
                return true;
            }
            const err = await res.json().catch(() => ({}));
            showToast(`Failed: ${err.detail || res.status}`, 'danger');
        } catch {
            showToast('Error updating account', 'danger');
        }
        return false;
    };
}

export function ProfileSection() {
    const { currentUser } = useUser();
    const saveSelf = useSaveSelf();
    const [username, setUsername] = useState('');
    const [fullName, setFullName] = useState('');
    // Empty means "no recipe stored yet" — seeded from the username instead.
    const [avatarId, setAvatarId] = useState('');
    const [saving, setSaving] = useState(false);
    // The picker is nine slot tabs and a thumbnail grid — most visits are to fix a
    // name, so it opens on request instead of taking the top half of the page.
    const [pickerOpen, setPickerOpen] = useState(false);

    const template = currentUser?.role?.default_avatar_id;
    // The strap matches the shirt where its colour is pinned; a seed's own is not known.
    const shirt = resolveRecipe(avatarId, username, template).colors.clothingColor;

    useEffect(() => {
        if (!currentUser) return;
        setUsername(currentUser.username);
        setFullName(currentUser.full_name);
        setAvatarId(currentUser.avatar_id || '');
    }, [currentUser]);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        await saveSelf({ username, full_name: fullName, avatar_id: avatarId }, 'Profile saved');
        setSaving(false);
    };

    return (
        <form onSubmit={submit} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '14px 24px', fontFamily: xpFont }}>
            {/* Your staff ID badge, changing as you type, beside the fields it shows. */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, width: 160 }}>
                <div className="staff-badge">
                    <span className="staff-badge-strap" style={shirt ? { background: `#${shirt}` } : undefined} aria-hidden="true" />
                    <span className="staff-badge-card">
                        <span className="staff-badge-slot" aria-hidden="true" />
                        <AvatarFrame size={104}>
                            <PixelAvatar avatarId={avatarId} seed={username} template={template} size={96} />
                        </AvatarFrame>
                        <span className="staff-badge-name">{fullName.trim() || '—'}</span>
                        <span className="staff-badge-user">@{username}</span>
                        {currentUser?.role && <Chip tone={BROWSER_TONES.count} truncate title={currentUser.role.name}>{currentUser.role.name}</Chip>}
                    </span>
                </div>
                <button type="button" className={XP_BTN} style={xpBtn({ padding: '2px 10px' })} aria-expanded={pickerOpen} onClick={() => setPickerOpen(o => !o)}>
                    <i className={`bi ${pickerOpen ? 'bi-check-lg' : 'bi-palette'}`} style={{ marginRight: 4 }} />{pickerOpen ? 'Done' : 'Change Avatar'}
                </button>
                <div style={{ ...settingsHint(), marginTop: 0, textAlign: 'center' }}>An administrator sets your role.</div>
            </div>
            {/* The basis is what drops the fields under the badge on a phone. */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, flex: '1 1 320px', minWidth: 0, maxWidth: 760 }}>
                {pickerOpen && (
                    <DetailSection title="Avatar">
                        {/* AvatarPicker owns the preview: one outside it can't show the
                            candidate you are hovering. */}
                        <FieldLabel hint="Hover an option to try it on; Shuffle rolls a whole new face. Save Profile keeps it.">Choose Avatar</FieldLabel>
                        <AvatarPicker value={avatarId} onChange={setAvatarId} seed={username} template={template} />
                    </DetailSection>
                )}
                <DetailSection title="Name">
                    <div style={settingsGrid(220)}>
                        <div>
                            <FieldLabel hint="What you sign in with.">Username</FieldLabel>
                            <input style={xpInput({ width: '100%' })} value={username} onChange={e => setUsername(e.target.value)} required />
                        </div>
                        <div>
                            <FieldLabel hint="Shown on documents you create and in activity logs.">Full Name</FieldLabel>
                            <input style={xpInput({ width: '100%' })} value={fullName} onChange={e => setFullName(e.target.value)} required />
                        </div>
                    </div>
                </DetailSection>
                <div style={{ ...settingsActions(), marginTop: 0 }}>
                    <button type="submit" disabled={saving} style={xpBtn({ ...BTN_TONES.primary, padding: '3px 14px' })} className={XP_BTN}>
                        <i className="bi bi-save" style={{ marginRight: 4 }} />Save Profile
                    </button>
                </div>
            </div>
        </form>
    );
}

export function PasswordSection() {
    const { showToast } = useToast();
    const saveSelf = useSaveSelf();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [saving, setSaving] = useState(false);
    const [open, setOpen] = useState(false);

    const close = () => { setOpen(false); setCurrent(''); setNext(''); setConfirm(''); };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (next !== confirm) {
            showToast('Passwords do not match', 'warning');
            return;
        }
        setSaving(true);
        if (await saveSelf({ password: next, current_password: current }, 'Password changed')) close();
        setSaving(false);
    };

    if (!open) {
        return (
            <div style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', maxWidth: 760,
                border: '1px solid #c8c4b6', background: '#faf9f4', fontFamily: xpFont, fontSize: 11,
            }}>
                <i className="bi bi-key-fill" style={{ color: '#888' }} />
                <span style={{ flex: 1 }}>Your password is set. An administrator can also reset it for you.</span>
                <button type="button" className={XP_BTN} style={xpBtn({ padding: '2px 10px' })} onClick={() => setOpen(true)}>
                    Change Password…
                </button>
            </div>
        );
    }

    return (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <DetailSection title="Change Password">
                <div style={{ ...settingsGrid(220), maxWidth: 760 }}>
                    <div>
                        <FieldLabel>Current Password</FieldLabel>
                        <input type="password" autoComplete="current-password" style={xpInput({ width: '100%' })}
                            value={current} onChange={e => setCurrent(e.target.value)} required placeholder="••••••••" />
                    </div>
                    <div>
                        <FieldLabel>New Password</FieldLabel>
                        <input type="password" autoComplete="new-password" style={xpInput({ width: '100%' })}
                            value={next} onChange={e => setNext(e.target.value)} required placeholder="••••••••" />
                    </div>
                    <div>
                        <FieldLabel>Confirm New Password</FieldLabel>
                        <input type="password" autoComplete="new-password" style={xpInput({ width: '100%' })}
                            value={confirm} onChange={e => setConfirm(e.target.value)} required placeholder="••••••••" />
                    </div>
                </div>
            </DetailSection>
            <div style={{ ...settingsActions(), marginTop: 0, maxWidth: 760 }}>
                <button type="button" onClick={close} style={xpBtn({ padding: '3px 14px' })} className={XP_BTN}>Cancel</button>
                <button type="submit" disabled={saving || !next} style={xpBtn({ ...BTN_TONES.primary, padding: '3px 14px' })} className={XP_BTN}>
                    <i className="bi bi-key" style={{ marginRight: 4 }} />Change Password
                </button>
            </div>
        </form>
    );
}
