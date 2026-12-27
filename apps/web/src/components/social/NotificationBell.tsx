/**
 * Sidebar bell icon with unread-count badge (polled every 30s). Opens a
 * panel of recent notifications and marks them read.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { notificationTokenAddress } from '../../lib/notification-links';
import { Bell } from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { trpc } from '../../utils/trpc';
import { useWalletAuth } from '../../lib/wallet-auth';

export function NotificationBell() {
  const [isOpen, setIsOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isAuthenticated } = useWalletAuth();

  const { data: unreadData } = useQuery(
    trpc.social.getUnreadCount.queryOptions(undefined, {
      refetchInterval: 30_000,
      enabled: isAuthenticated,
    })
  );

  const { data: notificationsData } = useQuery(
    trpc.social.getNotifications.queryOptions({ limit: 10 }, { enabled: isOpen && isAuthenticated })
  );

  const markRead = useMutation(
    trpc.social.markRead.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: [['social', 'getUnreadCount']] });
        queryClient.invalidateQueries({ queryKey: [['social', 'getNotifications']] });
      },
    })
  );

  const unreadCount = unreadData?.count ?? 0;
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close on Escape key
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        setIsOpen(false);
      }
    },
    [isOpen]
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  return (
    <div className="relative">
      <button
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen && unreadCount > 0) {
            markRead.mutate({ all: true });
          }
        }}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={isOpen}
        aria-haspopup="true"
        className="relative p-2 text-zinc-400 hover:text-foreground transition-colors"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 bg-primary text-primary-foreground text-[10px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <>
          {/* Backdrop */}
          <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />

          {/* Dropdown */}
          <div
            ref={dropdownRef}
            role="menu"
            aria-label="Notifications"
            className="fixed bottom-4 left-[calc(var(--sidebar-w,0px)+0.5rem)] w-80 bg-card border border-border rounded-xl shadow-xl z-50 overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-border flex justify-between items-center">
              <h3 className="font-semibold text-foreground text-sm">Notifications</h3>
              {unreadCount > 0 && (
                <button
                  onClick={() => markRead.mutate({ all: true })}
                  className="text-xs text-violet-400 hover:text-violet-300"
                >
                  Mark all read
                </button>
              )}
            </div>

            <div className="max-h-80 overflow-y-auto">
              {notificationsData?.notifications.length === 0 ? (
                <div className="px-4 py-8 text-center text-muted-foreground text-sm">
                  No notifications yet
                </div>
              ) : (
                notificationsData?.notifications.map((notif: any) => (
                  <div
                    key={notif.id}
                    role={notificationTokenAddress(notif) ? 'menuitem' : undefined}
                    tabIndex={notificationTokenAddress(notif) ? 0 : undefined}
                    onClick={() => {
                      const token = notificationTokenAddress(notif);
                      if (!token) return;
                      setIsOpen(false);
                      navigate({ to: '/tokens/$address', params: { address: token } });
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      const token = notificationTokenAddress(notif);
                      if (!token) return;
                      setIsOpen(false);
                      navigate({ to: '/tokens/$address', params: { address: token } });
                    }}
                    className={`px-4 py-3 border-b border-zinc-800/50 hover:bg-zinc-800/50 transition-colors ${
                      notificationTokenAddress(notif) ? 'cursor-pointer' : ''
                    } ${!notif.read ? 'bg-violet-900/10' : ''}`}
                  >
                    <div className="flex items-start gap-3">
                      {notif.actorAvatarUrl ? (
                        <img
                          src={notif.actorAvatarUrl}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="w-8 h-8 rounded-full"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-foreground/10 flex items-center justify-center text-xs text-muted-foreground">
                          {notif.actorDisplayName?.[0] || '?'}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-foreground">{notif.message}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {notif.createdAt?.toDate
                            ? new Date(notif.createdAt.toDate()).toLocaleDateString()
                            : ''}
                        </p>
                      </div>
                      {!notif.read && (
                        <div className="w-2 h-2 rounded-full bg-violet-500 mt-1.5 flex-shrink-0" />
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
