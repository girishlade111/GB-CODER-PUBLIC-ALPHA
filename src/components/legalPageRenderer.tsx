import React from 'react';
import PrivacyPolicyPage from './pages/PrivacyPolicyPage';
import TermsOfServicePage from './pages/TermsOfServicePage';
import ContactPage from './pages/ContactPage';
import CookiePolicyPage from './pages/CookiePolicyPage';
import DisclaimerPage from './pages/DisclaimerPage';
import LegalPageLayout, { type LegalPageLayoutProps } from './LegalPageLayout';

export const renderLegalPage = (
    view: string,
    props: Omit<LegalPageLayoutProps, 'pageComponent'>
): React.ReactElement | null => {
    let pageComponent: React.ReactNode = null;

    switch (view) {
        case 'privacy':
            pageComponent = <PrivacyPolicyPage />;
            break;
        case 'terms':
            pageComponent = <TermsOfServicePage />;
            break;
        case 'contact':
            pageComponent = <ContactPage />;
            break;
        case 'cookies':
            pageComponent = <CookiePolicyPage />;
            break;
        case 'disclaimer':
            pageComponent = <DisclaimerPage />;
            break;
        default:
            return null;
    }

    return <LegalPageLayout {...props} pageComponent={pageComponent} />;
};
