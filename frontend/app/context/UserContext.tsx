'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../components/shared/apiBase';
import { accessTokenTtl, authedFetch, endServerSession, getAccessToken, refreshAccessToken, setAccessToken } from '../components/shared/authToken';
import { rememberAvatar, rememberIdentity } from '../components/shared/avatarCache';
import { resolveRecipe, serializeRecipe } from '../components/shared/avatarRecipe';

interface Permission {
    id: string;
    code: string;
    description: string;
}

interface Role {
    id: string;
    name: string;
    permissions: Permission[];
    allowed_work_center_types?: string[] | null;
    allowed_categories?: string[] | null;
    allowed_locations?: string[] | null;
    /** Avatar template for users in this role with no saved avatar of their own. */
    default_avatar_id?: string | null;
}

export interface User {

    id: string;

    username: string;

    full_name: string;

    role: Role;

    permissions: Permission[]; // Direct granular permissions

    avatar_id?: string | null;
    is_active: boolean;
    last_login_at?: string | null;
}



/**
 * Ordered boot checkpoints, consumed by BootSplash to draw a determinate bar.
 * Each value is a real awaited stage, so the order here is the order of work:
 * client hydration → read stored token → validate it against /users/me → done.
 */
export type BootPhase = 'hydrating' | 'session' | 'verifying' | 'ready';

interface UserContextType {
    currentUser: User | null;
    users: User[];
    setCurrentUser: (user: User) => void;
    hasPermission: (permissionCode: string) => boolean;
    hasAnyPermission: (...permissionCodes: string[]) => boolean;
    hasWorkCenterScope: (centerType?: string | null) => boolean;
    hasCategoryScope: (categoryId?: string | null) => boolean;
    hasLocationScope: (locationId?: string | null) => boolean;
    refreshUsers: () => Promise<void>;
    login: (username: string, password: string) => Promise<boolean | 'network_error' | 'locked'>;
    logout: () => void;
    loading: boolean;
    bootPhase: BootPhase;
    /** A stored session is waiting for the server to answer; boot keeps retrying. */
    serverDown: boolean;
}



const UserContext = createContext<UserContextType | undefined>(undefined);



export function UserProvider({ children }: { children: React.ReactNode }) {

    const [currentUser, setCurrentUser] = useState<User | null>(null);
    const [users, setUsers] = useState<User[]>([]);
    const [loading, setLoading] = useState(true);
    const [bootPhase, setBootPhase] = useState<BootPhase>('hydrating');
    const [serverDown, setServerDown] = useState(false);

    const login = async (username, password): Promise<boolean | 'network_error' | 'locked'> => {
        const formData = new FormData();
        formData.append('username', username);
        formData.append('password', password);

        try {
            const res = await fetch(`${API_BASE}/token`, {
                method: 'POST',
                body: formData,
                credentials: 'include', // stores the refresh cookie
            });

            if (res.status === 429) return 'locked';
            if (!res.ok) return false;

            const data = await res.json();
            setAccessToken(data.access_token);
            return await fetchCurrentUser();
        } catch (e) {
            return 'network_error';
        }
    };

    // Stable on purpose: DataContext's authFetch is memoized on it, and every list
    // effect depends on authFetch — a fresh logout each render re-sent each page's
    // requests once per UserProvider render (3 extra on boot).
    const logout = useCallback(() => {
        endServerSession();
        localStorage.removeItem('access_token');
        setCurrentUser(null);
    }, []);

    // False = the server refused the session, the only thing that signs anyone out.
    // Throws when it couldn't be asked: that says nothing about the session.
    const fetchCurrentUser = async (): Promise<boolean> => {
        const res = await authedFetch(`${API_BASE}/users/me`);
        if (res.status === 401) { logout(); return false; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setCurrentUser(await res.json());
        return true;
    };

    const refreshUsers = async () => {
        if (!getAccessToken()) return;

        try {
            const res = await authedFetch(`${API_BASE}/users`);
            if (res.ok) {
                setUsers(await res.json());
            }
        } catch (e) {
            console.error("Failed to fetch users", e);
        }
    };

    // Boot sequence, deliberately split across two effects: setting 'session'
    // and then 'verifying' inside one pass would batch into a single render and
    // the boot bar would skip a step it is supposed to be reporting.
    useEffect(() => { setBootPhase('session'); }, []);

    useEffect(() => {
        if (bootPhase !== 'session') return;
        (async () => {
            // No stored access token but maybe a live refresh cookie — Safari
            // clears script storage after 7 idle days, the httpOnly cookie stays.
            if (getAccessToken() || await refreshAccessToken(null).catch(() => null)) {
                setBootPhase('verifying');
                for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
                    try { await fetchCurrentUser(); break; } catch { setServerDown(true); }
                    await new Promise(r => setTimeout(r, wait));
                }
                setServerDown(false);
            }
            setBootPhase('ready');
            setLoading(false);
        })();
    }, [bootPhase]);

    // Renew the access token shortly before it lapses, and as soon as a phone
    // wakes the app (timers don't run while it sleeps), so raw fetches and the
    // WebSocket handshake rarely meet an expired token in the first place.
    useEffect(() => {
        if (!currentUser) return;
        const renew = () => { if (document.visibilityState === 'visible' && accessTokenTtl() < 120) refreshAccessToken().catch(() => {}); };
        const id = setInterval(renew, 60_000);
        document.addEventListener('visibilitychange', renew);
        return () => { clearInterval(id); document.removeEventListener('visibilitychange', renew); };
    }, [currentUser]);

    // Cache the signed-in user's avatar recipe locally so the pre-auth login
    // screen can greet them with their own face. Hooked to currentUser rather
    // than to login() so it also covers session restore and profile saves —
    // including a reset back to the default, which forgets the old recipe.
    useEffect(() => {
        if (!currentUser) return;
        // Remember the EFFECTIVE recipe, not just an explicitly saved one: a role
        // template lives behind auth, so the login screen can't re-derive it from
        // the username the way it can re-derive a plain seeded face. Without this
        // an executive would meet the unconstrained face on the login screen and
        // their real one a second later.
        rememberAvatar(currentUser.username, serializeRecipe(resolveRecipe(
            currentUser.avatar_id,
            currentUser.username,
            currentUser.role?.default_avatar_id,
        )));
        // Same trade as the avatar: the login screen's staff ID card wants a name
        // and a role, both of which sit behind auth. Cached on the way in rather
        // than served to an unauthenticated caller.
        rememberIdentity(currentUser.username, {
            fullName: currentUser.full_name,
            role: currentUser.role?.name,
        });
    }, [currentUser]);

    const hasPermission = (permissionCode: string): boolean => {
        if (!currentUser) return false;
        
        // 1. Check Role permissions
        if (currentUser.role) {
            if (currentUser.role.permissions.some(p => p.code === 'admin.access')) return true;
            if (currentUser.role.permissions.some(p => p.code === permissionCode)) return true;
        }

        // 2. Check Direct (Granular) permissions
        if (currentUser.permissions && currentUser.permissions.some(p => p.code === permissionCode)) {
            return true;
        }
        
        return false;
    };

    const hasAnyPermission = (...permissionCodes: string[]): boolean => {
        return permissionCodes.some(hasPermission);
    };

    const hasWorkCenterScope = (centerType?: string | null): boolean => {
        const allowed = currentUser?.role?.allowed_work_center_types;
        if (!allowed || allowed.length === 0 || !centerType) return true;
        return allowed.includes(centerType);
    };

    const hasCategoryScope = (categoryId?: string | null): boolean => {
        const allowed = currentUser?.role?.allowed_categories;
        if (!allowed || allowed.length === 0 || !categoryId) return true;
        return allowed.includes(categoryId);
    };

    const hasLocationScope = (locationId?: string | null): boolean => {
        const allowed = currentUser?.role?.allowed_locations;
        if (!allowed || allowed.length === 0 || !locationId) return true;
        return allowed.includes(locationId);
    };

    return (
        <UserContext.Provider value={{ currentUser, users, setCurrentUser, hasPermission, hasAnyPermission, hasWorkCenterScope, hasCategoryScope, hasLocationScope, refreshUsers, login, logout, loading, bootPhase, serverDown }}>
            {children}
        </UserContext.Provider>
    );
}

export const useUser = () => {
    const context = useContext(UserContext);
    if (!context) throw new Error('useUser must be used within UserProvider');
    return context;
};
