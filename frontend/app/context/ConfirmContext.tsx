'use client';

import React, { createContext, useContext, useState, useCallback } from 'react';
import ConfirmModal from '../components/shared/ConfirmModal';
import { useLanguage } from './LanguageContext';

interface ConfirmOptions {
    title?: string;
    message: string;
    confirmText?: string;
    variant?: 'danger' | 'primary' | 'warning' | 'success';
}

interface ConfirmContextType {
    confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextType | undefined>(undefined);

// Every delete dialog in the app is titled "Delete ..." (Delete Item, Delete BOMs, ...).
// Those get a second warning before they resolve true, so a slip can't delete anything.
const isDelete = (o: ConfirmOptions) => /^delete\b/i.test((o.title || '').trim());
// The second dialog's button sits where the first one's was: hold it disabled briefly
// so a double-click can't sail through both.
const SECOND_ARM_MS = 800;

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
    const [isOpen, setIsOpen] = useState(false);
    const [options, setOptions] = useState<ConfirmOptions>({ title: 'Confirm', message: '' });
    const [resolveRef, setResolveRef] = useState<((value: boolean) => void) | null>(null);
    const [armed, setArmed] = useState(true);
    const { t } = useLanguage();

    const ask = useCallback((confirmOptions: ConfirmOptions) => {
        return new Promise<boolean>((resolve) => {
            setOptions({
                title: confirmOptions.title || 'Confirm Action',
                message: confirmOptions.message,
                confirmText: confirmOptions.confirmText || 'Confirm',
                variant: confirmOptions.variant || 'danger'
            });
            setResolveRef(() => resolve);
            setIsOpen(true);
        });
    }, []);

    const confirm = useCallback(async (confirmOptions: ConfirmOptions) => {
        if (!(await ask(confirmOptions))) return false;
        if (!isDelete(confirmOptions)) return true;
        setArmed(false);
        setTimeout(() => setArmed(true), SECOND_ARM_MS);
        return ask({
            title: t('delete_second_title'),
            message: t('delete_second_message'),
            confirmText: t('delete_second_button'),
            variant: 'danger',
        });
    }, [ask, t]);

    const handleConfirm = useCallback(() => {
        if (resolveRef) resolveRef(true);
        setIsOpen(false);
    }, [resolveRef]);

    const handleCancel = useCallback(() => {
        if (resolveRef) resolveRef(false);
        setIsOpen(false);
    }, [resolveRef]);

    return (
        <ConfirmContext.Provider value={{ confirm }}>
            {children}
            {/* This provider sits above MainLayout, so the dialog renders outside the
                `.app-container.ui-style-classic` that carries the theme tokens — its red
                title bar and danger button then resolve to nothing (beige bar, white-on-
                white button). Re-enter the theme scope here. Classic is the only style
                (ThemeContext), and ThemeProvider is below this one, so it is named directly.
                display:contents: the wrapper only scopes tokens — no box, so the class's
                own background never paints. */}
            <div className="ui-style-classic" style={{ display: 'contents' }}>
                <ConfirmModal
                    isOpen={isOpen}
                    onClose={handleCancel}
                    onConfirm={handleConfirm}
                    title={options.title || 'Confirm'}
                    message={options.message}
                    confirmText={options.confirmText}
                    variant={options.variant}
                    confirmDisabled={!armed}
                />
            </div>
        </ConfirmContext.Provider>
    );
}

export const useConfirm = () => {
    const context = useContext(ConfirmContext);
    if (!context) throw new Error('useConfirm must be used within ConfirmProvider');
    return context;
};
