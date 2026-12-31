'use client';

import React from 'react';
import { FormSection } from '@bryanadamg/terras-ui/components/FormSection';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import { MasterDetail as BaseMasterDetail, type MasterDetailProps } from '@bryanadamg/terras-ui/components/MasterDetail';

/**
 * terras-ui's list/detail panel is two fixed columns, which on a phone leaves the
 * detail about 100px. There the list stacks above the detail in the same frame,
 * as in terras-crm.
 */
export function MasterDetail(props: MasterDetailProps) {
    if (!useIsMobile()) return <BaseMasterDetail {...props} />;
    return (
        <FormSection icon={props.icon} title={props.title} right={props.right}
            style={{ marginBottom: 0, ...props.style, height: 'auto' }} bodyStyle={{ padding: 0 }}>
            <div style={{
                display: 'flex', flexDirection: 'column', overflow: 'auto', maxHeight: 'calc(var(--app-vh) * 0.4)',
                background: 'var(--terras-master-list-bg, #f4f2ea)',
                borderBottom: '1px solid var(--terras-master-list-edge, #d6d3c6)',
            }}>
                {props.list}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0, padding: 12 }}>{props.detail}</div>
        </FormSection>
    );
}
