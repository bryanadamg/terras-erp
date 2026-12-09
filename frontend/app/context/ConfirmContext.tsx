'use client';

import React, { useCallback } from 'react';
import { ConfirmProvider as UIConfirmProvider, useConfirm as useUIConfirm } from '@bryanadamg/terras-ui/components/ConfirmModal';
import { useLanguage } from './LanguageContext';

// terras-ui's awaitable confirm (moved there from this file): asks twice before
// a "Delete …" title, the second button armed after 800ms. erp's call sites say
// `variant`; the package says `tone`.
interface ConfirmOptions {
    title?: string;
    message: string;
    confirmText?: string;
    variant?: 'danger' | 'primary' | 'warning' | 'success';
}

const ICONS = {
    danger: <i className="bi bi-exclamation-triangle" />,
    warning: <i className="bi bi-exclamation-triangle" />,
    success: <i className="bi bi-check-circle" />,
    primary: <i className="bi bi-info-circle" />,
};

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
    const { t } = useLanguage();
    return (
        // Sits above MainLayout's `.ui-style-classic`, so the dialog re-enters it.
        <UIConfirmProvider
            className="ui-style-classic"
            icons={ICONS}
            labels={{
                secondTitle: t('delete_second_title'),
                secondMessage: t('delete_second_message'),
                secondConfirm: t('delete_second_button'),
            }}
        >
            {children}
        </UIConfirmProvider>
    );
}

export const useConfirm = () => {
    const { confirm } = useUIConfirm();
    return {
        confirm: useCallback(
            ({ variant, ...o }: ConfirmOptions) => confirm({ ...o, tone: variant }),
            [confirm],
        ),
    };
};
