import React, { useEffect, useState } from 'react';
import { Analytics } from '@vercel/analytics/react';
import App from './App';
import { AuthProvider } from './features/auth/AuthContext';
import { ANALYTICS_CONSENT_EVENT, hasAnalyticsConsent } from './utils/analytics';

const ConsentGatedVercelAnalytics: React.FC = () => {
    const [allowed, setAllowed] = useState<boolean>(() => hasAnalyticsConsent());

    useEffect(() => {
        const syncConsent = () => setAllowed(hasAnalyticsConsent());
        window.addEventListener('storage', syncConsent);
        window.addEventListener(ANALYTICS_CONSENT_EVENT, syncConsent);
        return () => {
            window.removeEventListener('storage', syncConsent);
            window.removeEventListener(ANALYTICS_CONSENT_EVENT, syncConsent);
        };
    }, []);

    if (!allowed) return null;

    return <Analytics beforeSend={(event) => (hasAnalyticsConsent() ? event : null)} />;
};

const AppWrapper: React.FC = () => {
    return (
        <AuthProvider>
            <App />
            <ConsentGatedVercelAnalytics />
        </AuthProvider>
    );
};

export default AppWrapper;
