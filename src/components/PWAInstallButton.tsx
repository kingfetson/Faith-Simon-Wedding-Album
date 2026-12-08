import { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="px-3.5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="px-3.5 py-2 text-xs font-medium rounded-lg bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] text-[#18181B] dark:text-[#F4F4F5] hover:border-[#1B4332] dark:hover:border-[#74C69D] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Smartphone className="w-3.5 h-3.5 text-[#1B4332] dark:text-[#74C69D]" aria-hidden="true" />
          Add to Home
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#141416] border border-[#E7E5E0] dark:border-[#27272A] p-6 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3
                    id="ios-install-title"
                    className="font-serif text-2xl text-[#18181B] dark:text-[#F4F4F5]"
                  >
                    Install on iPhone or iPad
                  </h3>
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-1">
                    Keep the wedding album one tap away all weekend.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close iOS install instructions"
                  className="w-9 h-9 rounded-lg text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ol className="space-y-2.5 text-sm text-[#27272A] dark:text-[#D4D4D8]">
                <li className="flex items-start gap-2.5">
                  <span className="font-semibold text-[#1B4332] dark:text-[#74C69D] shrink-0">1.</span>
                  <span>
                    Tap the{' '}
                    <span className="font-medium inline-flex items-center gap-1">
                      <Share className="w-3.5 h-3.5 inline" aria-hidden="true" /> Share
                    </span>{' '}
                    button in your Safari toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-semibold text-[#1B4332] dark:text-[#74C69D] shrink-0">2.</span>
                  <span>
                    Scroll down and select{' '}
                    <span className="font-medium">Add to Home Screen</span>.
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2.5 rounded-lg bg-[#1B4332] dark:bg-[#2D6A4F] text-white text-xs font-medium hover:bg-[#143326] dark:hover:bg-[#245740] transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
