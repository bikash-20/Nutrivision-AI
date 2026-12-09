import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useLanguage } from '../i18n/LanguageContext';
import { useTokens } from '../theme/useTokens';

interface PhoneFrameProps {
  children: React.ReactNode;
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  onLogoClick?: () => void;
}

/**
 * Responsive phone frame for the demo.
 *
 * - Mobile (≤820px): fills the viewport like a native app
 * - Desktop (>820px): full-width workspace shell
 */
export default function PhoneFrame({ children, headerRight, footer, onLogoClick }: PhoneFrameProps) {
  const { theme } = useTokens();
  const isDark = theme === 'dark';
  const { language } = useLanguage();
  const isBn = language === 'bn';
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined') return false;
    return typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 820px)').matches
      : window.innerWidth <= 820;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      setIsMobile(window.innerWidth <= 820);
      return;
    }
    const mq = window.matchMedia('(max-width: 820px)');
    setIsMobile(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    mq.addListener(handler);
    return () => mq.removeListener(handler);
  }, []);

  // ── Mobile: full-screen native-app feel ──────────────────────────────
  if (isMobile) {
    return (
      <div
        style={{
          height: '100dvh',
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Gradient background */}
        <div className="sage-bg" />

        {/* App header */}
        <div
          className="app-mobile-header"
          style={{
            position: 'relative',
            zIndex: 3,
            // Reserve space for the iOS status bar / browser URL bar so the
            // header doesn't slide under the device chrome.
            paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)',
            paddingBottom: 10,
            paddingLeft: 16,
            paddingRight: 16,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            background: isDark ? 'rgba(27, 20, 17, 0.55)' : 'rgba(42, 22, 13, 0.36)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className="app-mobile-brand"
            onClick={onLogoClick}
            aria-label={isBn ? 'হোম পেজে যান' : 'Go to landing page'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: 0,
              border: 'none',
              background: 'transparent',
              cursor: onLogoClick ? 'pointer' : 'default',
              minWidth: 0,
              flexShrink: 1,
            }}
          >
            <img
              src="/icon-96.png"
              alt=""
              aria-hidden="true"
              width={26}
              height={26}
              style={{
                borderRadius: 8,
                flexShrink: 0,
                boxShadow: '0 4px 12px rgba(61, 39, 29, 0.22)',
              }}
            />
            <span
              className="app-mobile-brand-text"
              style={{
                fontFamily: "var(--font-serif)",
                fontWeight: 600,
                fontSize: 19,
                color: isDark ? '#F9F2E4' : '#FFF7EE',
                letterSpacing: '-0.015em',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {isBn ? 'নিউট্রিভিশন' : 'NutriVision'}
            </span>
          </button>
          {headerRight}
        </div>

        {/* Screen content */}
        <div
          className="app-mobile-content"
          style={{
            position: 'relative',
            zIndex: 2,
            flex: 1,
            minHeight: 0,
            overflowX: 'hidden',
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            overscrollBehavior: 'contain',
            paddingTop: 8,
            paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 112px)',
          }}
        >
          {children}
        </div>
        {footer}
      </div>
    );
  }

  // ── Desktop: full-width app shell ───────────────────────────────────
  return (
    <motion.div
      className="app-desktop-shell"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ opacity: { duration: 0.4 }, y: { duration: 0.45, ease: [0.22, 1, 0.36, 1] } }}
    >
      <div className="sage-bg" />

      <header className="app-desktop-header">
        <button
          type="button"
          className="app-desktop-brand"
          onClick={onLogoClick}
          aria-label={isBn ? 'হোম পেজে যান' : 'Go to landing page'}
        >
          <img
            src="/icon-96.png"
            alt=""
            aria-hidden="true"
            width={28}
            height={28}
          />
          <span>{isBn ? 'নিউট্রিভিশন' : 'NutriVision'}</span>
        </button>
        {headerRight}
      </header>

      <main className="app-desktop-content">{children}</main>
      {footer}
    </motion.div>
  );
}
