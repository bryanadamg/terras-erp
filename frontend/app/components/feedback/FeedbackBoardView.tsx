'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ShellTone } from '@bryanadamg/terras-ui/types';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { API_BASE } from '../shared/apiBase';
import { ShellWindow, ShellTitleBar, ToolbarButton, scrollAreaStyle } from '../shared/shellTheme';
import { toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import FeedbackButton, { SENT_EVENT } from '../shared/FeedbackButton';
import { lvRow, lvTd } from '../shared/listViewTheme';
import { Chip, CodeChip, familyTint, XPEmptyState, XPStatusBar } from '../shared/xpTheme';
import { SkeletonBar } from '@bryanadamg/terras-ui/components/Skeleton';
import type { StatusFamily } from '../shared/xpTheme';

// Shared board of feedback reports, read back from the GitHub inbox by
// GET /feedback/board. Shows a report only once it has been triaged (labelled),
// with no sender — people find their own by its title. See feedback_service.board_items.

type Column = 'urgent' | 'high' | 'low' | 'feature' | 'done';

interface BoardItem {
    number: number;
    title: string;
    column: Column;
    triage: Exclude<Column, 'done'>;  // the column it sat in before Done
    opened_on: string;
    closed_on: string | null;
    version: string | null;
}

const COLUMNS: { key: Column; tone: ShellTone; icon: string }[] = [
    { key: 'urgent', tone: 'red', icon: 'bi-exclamation-octagon' },
    { key: 'high', tone: 'amber', icon: 'bi-calendar-week' },
    { key: 'low', tone: 'grey', icon: 'bi-hourglass-split' },
    { key: 'feature', tone: 'blue', icon: 'bi-stars' },
    { key: 'done', tone: 'green', icon: 'bi-check2-circle' },
];

// Chip palette per triage column, so a Done card still says what it was fixed as.
const TRIAGE_FAMILY: Record<BoardItem['triage'], StatusFamily> = { urgent: 'red', high: 'amber', low: 'gray', feature: 'blue' };

const UNAVAILABLE = { available: false, items: [] as BoardItem[], pending: 0 };

// Placeholder cards while the board loads, in the column's real frame: a few in
// the open columns, more under Done, the way a real board usually looks.
const SKELETON_ROWS: Record<Column, number> = { urgent: 1, high: 2, low: 1, feature: 1, done: 7 };

function CardSkeleton({ idx }: { idx: number }) {
    return (
        <tr style={lvRow(idx)}>
            <td style={{ ...lvTd(), width: 1, verticalAlign: 'top' }}><SkeletonBar width={30} height={14} /></td>
            <td style={{ ...lvTd(), borderRight: 'none' }}>
                <SkeletonBar width="92%" height={11} />
                <div style={{ height: 4 }} />
                <SkeletonBar width="60%" height={11} />
                <div style={{ height: 5 }} />
                <SkeletonBar width={90} height={9} />
            </td>
        </tr>
    );
}

export default function FeedbackBoardView() {
    const { authFetch } = useData();
    const { t } = useLanguage();
    const [board, setBoard] = useState<typeof UNAVAILABLE | null>(null);

    const load = useCallback(() => {
        authFetch(`${API_BASE}/feedback/board`)
            .then(res => (res.ok ? res.json() : UNAVAILABLE))
            .catch(() => UNAVAILABLE)
            .then(setBoard);
    }, [authFetch]);
    useEffect(() => {
        load();
        // A report just sent counts as pending at once, wherever it was sent from.
        window.addEventListener(SENT_EVENT, load);
        return () => window.removeEventListener(SENT_EVENT, load);
    }, [load]);

    // Drawn in its real frame from the first paint: the toolbar's New Feedback
    // works before GitHub has answered, and only the cards wait.
    const loading = board === null;

    return (
        // Same outer frame as every other page; each column is a panel inside it.
        <ShellWindow fill="page">
            <div style={xpToolbar({ padding: '4px 8px' })}>
                {/* Everyone's reports awaiting review (anonymous, so never "yours"):
                    the sender's sign theirs landed, and the triager's reminder. */}
                {!!board?.pending && (
                    <Chip size="sm" icon="bi-hourglass-split" tone={familyTint('amber')} title={t('feedback_pending_hint')}>
                        {t('feedback_pending').replace('{n}', String(board!.pending))}
                    </Chip>
                )}
                <ToolbarCount right>{loading ? <SkeletonBar width={70} height={12} /> : t('feedback_board_count').replace('{n}', String(board.items.length))}</ToolbarCount>
                <FeedbackButton trigger={open => (
                    <ToolbarButton tone="create" icon="bi-chat-square-text" onClick={open}>{t('fb_new')}</ToolbarButton>
                )} />
            </div>
            {loading || board.available ? (
                <div style={{ display: 'flex', gap: 6, flex: 1, minHeight: 0, overflowX: 'auto', padding: 4 }}>
                    {COLUMNS.map(col => {
                        const items = board?.items.filter(i => i.column === col.key) ?? [];
                        return (
                            <ShellWindow key={col.key} fill={false} style={{ flex: '1 0 200px', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                                <ShellTitleBar
                                    tone={col.tone}
                                    icon={col.icon}
                                    title={t(`fb_col_${col.key}`)}
                                    right={<span style={{ fontSize: 10, fontWeight: 'normal' }}>{loading ? '' : items.length}</span>}
                                />
                                <div style={{ ...scrollAreaStyle, background: 'var(--terras-table-bg, #fff)' }}>
                                    {loading ? (
                                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                            <tbody>
                                                {Array.from({ length: SKELETON_ROWS[col.key] }, (_, i) => <CardSkeleton key={i} idx={i} />)}
                                            </tbody>
                                        </table>
                                    ) : items.length === 0 ? <XPEmptyState message={t('feedback_board_empty')} /> : (
                                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                            <tbody>
                                                {items.map((item, idx) => (
                                                    <tr key={item.number} style={lvRow(idx)}>
                                                        <td style={{ ...lvTd(), width: 1, verticalAlign: 'top' }}>
                                                            <CodeChip code={`#${item.number}`} />
                                                        </td>
                                                        <td style={{ ...lvTd(), borderRight: 'none', wordBreak: 'break-word' }}>
                                                            <div>{item.title}</div>
                                                            <div style={{ fontSize: 9, color: '#666', display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                                                {col.key === 'done' && item.triage && (
                                                                    <Chip size="xs" tone={familyTint(TRIAGE_FAMILY[item.triage])}>{t(`fb_tag_${item.triage}`)}</Chip>
                                                                )}
                                                                {col.key === 'done'
                                                                    ? `${t('fb_fixed')} · ${item.version ?? item.closed_on}`
                                                                    : item.opened_on}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                </div>
                            </ShellWindow>
                        );
                    })}
                </div>
            ) : (
                <div style={{ flex: 1 }}>
                    <XPEmptyState message={t('feedback_board_unavailable')} icon="bi-cloud-slash" />
                </div>
            )}
            <XPStatusBar style={{ marginTop: 0 }}>{t('feedback_board_hint')}</XPStatusBar>
        </ShellWindow>
    );
}
