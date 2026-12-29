import { useState, useEffect } from 'react';
import { useToast } from '../shared/Toast';
import { STATIC_BASE as API_BASE } from '../shared/apiBase';
import { xpBtn, xpFont, XP_BTN } from '../shared/xpTheme';
import { field as xpInput, BTN_TONES } from '@bryanadamg/terras-ui/styles';
import { FieldLabel } from '@bryanadamg/terras-ui/components/Field';
import { settingsActions, settingsGrid, settingsHint, SETTINGS_FIELD_GAP } from './settingsStyles';
import { DetailSection } from '@bryanadamg/terras-ui/components/MasterDetail';

export default function CompanyProfileView({ profile, onUpdate, onUploadLogo, authFetch }: any) {
    const { showToast } = useToast();
    const [editProfile, setEditProfile] = useState({
        name: '',
        address: '',
        phone: '',
        email: '',
        website: '',
        tax_id: '',
    });
    const [isSaving, setIsSaving] = useState(false);
    const [isUploading, setIsUploading] = useState(false);


    useEffect(() => {
        if (profile) {
            setEditProfile({
                name: profile.name || '',
                address: profile.address || '',
                phone: profile.phone || '',
                email: profile.email || '',
                website: profile.website || '',
                tax_id: profile.tax_id || '',
            });
        }
    }, [profile]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSaving(true);
        try {
            // Weighing tolerance is edited under Production Rules; the PUT is a
            // partial update, so leaving it out here keeps it as it is.
            await onUpdate(editProfile);
            showToast('Company profile updated!', 'success');
        } catch (e: any) {
            showToast(e?.message || 'Failed to update profile', 'danger');
        } finally {
            setIsSaving(false);
        }
    };

    const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!e.target.files?.[0]) return;
        setIsUploading(true);
        try {
            const formData = new FormData();
            formData.append('file', e.target.files[0]);
            await onUploadLogo(formData);
            showToast('Logo uploaded successfully!', 'success');
        } catch (e: any) {
            showToast(e?.message || 'Failed to upload logo', 'danger');
        } finally {
            setIsUploading(false);
        }
    };

    const inputStyle = xpInput({ width: '100%' });
    const inputClass = '';

    return (
        <>
        <DetailSection title={<>Company Profile <span style={{ fontWeight: 'normal', textTransform: 'none', letterSpacing: 0, color: '#888' }}>· printed on document headers</span></>}>
            <form onSubmit={handleSubmit}>
                {/* Logo is one decision and the address block is another, so they
                    sit side by side and wrap as a unit — not as a bootstrap
                    column with a border hung off its edge. */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
                    <div style={{ width: 200, flexShrink: 0 }}>
                        <FieldLabel>Company Logo</FieldLabel>
                        <div style={{
                            border: '1px solid #7f9db9',
                            borderRadius: 0,
                            background: '#ffffff',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            height: 132, marginBottom: 6, padding: 8,
                        }}>
                            {profile?.logo_url ? (
                                <img src={`${API_BASE}${profile.logo_url}`} alt="Logo" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                            ) : (
                                <span style={settingsHint()}>No logo uploaded</span>
                            )}
                        </div>
                        <label
                            style={xpBtn({ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 })}
                        >
                            {isUploading ? <span className="spinner-border spinner-border-sm"></span> : <i className="bi bi-upload"></i>}
                            <span style={{ marginLeft: 4 }}>Upload Logo</span>
                            <input type="file" hidden onChange={handleLogoUpload} disabled={isUploading} accept="image/*" />
                        </label>
                        <div style={settingsHint()}>Transparent PNG, around 300 × 100 px.</div>
                    </div>

                    <div style={{ flex: '1 1 340px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: SETTINGS_FIELD_GAP }}>
                        <div>
                            <FieldLabel>Company Name</FieldLabel>
                            <input style={inputStyle} className={inputClass} value={editProfile.name} onChange={e => setEditProfile({ ...editProfile, name: e.target.value })} required />
                        </div>
                        <div>
                            <FieldLabel>Address</FieldLabel>
                            <textarea
                                style={xpInput({ width: '100%', height: 'auto', padding: '4px 6px', resize: 'vertical' as const })}
                                className={inputClass}
                                rows={2}
                                value={editProfile.address}
                                onChange={e => setEditProfile({ ...editProfile, address: e.target.value })}
                            />
                        </div>
                        <div style={settingsGrid(160)}>
                            <div>
                                <FieldLabel>Phone</FieldLabel>
                                <input style={inputStyle} className={inputClass} value={editProfile.phone} onChange={e => setEditProfile({ ...editProfile, phone: e.target.value })} />
                            </div>
                            <div>
                                <FieldLabel>Email</FieldLabel>
                                <input type="email" style={inputStyle} className={inputClass} value={editProfile.email} onChange={e => setEditProfile({ ...editProfile, email: e.target.value })} />
                            </div>
                            <div>
                                <FieldLabel>Website</FieldLabel>
                                <input style={inputStyle} className={inputClass} value={editProfile.website} onChange={e => setEditProfile({ ...editProfile, website: e.target.value })} />
                            </div>
                            <div>
                                <FieldLabel>Tax ID / NPWP</FieldLabel>
                                <input style={inputStyle} className={inputClass} value={editProfile.tax_id} onChange={e => setEditProfile({ ...editProfile, tax_id: e.target.value })} />
                            </div>
                        </div>
                    </div>
                </div>

                <div style={settingsActions()}>
                    <button
                        type="submit"
                        style={xpBtn({ ...BTN_TONES.primary, padding: '3px 14px', display: 'flex', alignItems: 'center', gap: 4 })}
                        className={XP_BTN}
                        disabled={isSaving}
                    >
                        {isSaving ? <span className="spinner-border spinner-border-sm"></span> : <i className="bi bi-save"></i>}
                        <span style={{ marginLeft: 4 }}>Save Profile</span>
                    </button>
                </div>
            </form>
        </DetailSection>

        {/* What the fields above turn into on paper, so an empty address or a
            missing logo shows up here rather than on a customer's Surat Jalan. */}
        <DetailSection title="Document Header Preview">
            <div style={{
                border: '1px solid #c8c4b6', background: '#fff', padding: '10px 14px',
                display: 'flex', alignItems: 'center', gap: 14, fontFamily: xpFont,
            }}>
                <div style={{ width: 110, height: 44, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {profile?.logo_url
                        ? <img src={`${API_BASE}${profile.logo_url}`} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                        : <span style={{ ...settingsHint(), border: '1px dashed #b0a898', padding: '10px 8px' }}>no logo</span>}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 'bold', fontSize: 13 }}>{editProfile.name || 'Company name'}</div>
                    <div style={{ fontSize: 10, color: '#555', whiteSpace: 'pre-line' }}>
                        {editProfile.address || <i style={{ color: '#aaa' }}>No address yet</i>}
                    </div>
                    <div style={{ fontSize: 10, color: '#555' }}>
                        {[editProfile.phone && `Tel ${editProfile.phone}`, editProfile.email, editProfile.website, editProfile.tax_id && `NPWP ${editProfile.tax_id}`].filter(Boolean).join(' · ')}
                    </div>
                </div>
                <div style={{ fontWeight: 'bold', fontSize: 14, color: '#555', letterSpacing: 1 }}>SURAT JALAN</div>
            </div>
        </DetailSection>
        </>
    );
}
