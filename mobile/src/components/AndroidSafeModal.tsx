import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  BackHandler,
  Modal,
  type ModalProps,
  Platform,
  StyleSheet,
  View
} from 'react-native';

interface ModalPortalContextValue {
  mount: (id: string, node: React.ReactNode) => void;
  unmount: (id: string) => void;
  enabled: boolean;
}

const ModalPortalContext = createContext<ModalPortalContextValue | null>(null);

export function useIsInsideModalPortal(): boolean {
  return Boolean(useContext(ModalPortalContext)?.enabled);
}

let nextModalId = 0;

/**
 * In-window overlay host for modals so Android avoids native Dialog dark-chrome bugs and
 * iOS/iPadOS sheets presented inside an existing native `<Modal>` (e.g. `SettingsNavigator`)
 * never spawn a forbidden second native `<Modal>` window.
 */
export function ModalPortalProvider({
  children,
  forcePortal = false
}: {
  children: React.ReactNode;
  forcePortal?: boolean;
}) {
  const [entries, setEntries] = useState<Array<{ id: string; node: React.ReactNode }>>([]);
  const enabled = forcePortal || Platform.OS !== 'ios';

  const mount = useCallback((id: string, node: React.ReactNode) => {
    setEntries((prev) => {
      const idx = prev.findIndex((entry) => entry.id === id);
      if (idx === -1) return [...prev, { id, node }];
      const next = prev.slice();
      next[idx] = { id, node };
      return next;
    });
  }, []);

  const unmount = useCallback((id: string) => {
    setEntries((prev) =>
      prev.some((entry) => entry.id === id)
        ? prev.filter((entry) => entry.id !== id)
        : prev
    );
  }, []);

  const value = useMemo(() => ({ mount, unmount, enabled }), [mount, unmount, enabled]);

  return (
    <ModalPortalContext.Provider value={value}>
      {children}
      {enabled && entries.length > 0 ? (
        <View style={[StyleSheet.absoluteFill, styles.portalHost]} pointerEvents="box-none">
          {entries.map((entry) => (
            <View key={entry.id} style={StyleSheet.absoluteFill} pointerEvents="box-none">
              {entry.node}
            </View>
          ))}
        </View>
      ) : null}
    </ModalPortalContext.Provider>
  );
}

/**
 * Renders inside the nearest enabled `ModalPortalProvider` (Android root window or nested iOS
 * in-Modal portal), falling back to a top-level native `<Modal>` on iOS root surfaces.
 */
export function AndroidSafeModal(props: ModalProps) {
  const { visible, children, onRequestClose } = props;
  const portal = useContext(ModalPortalContext);
  const usePortal = Boolean(portal?.enabled);

  const idRef = useRef<string | null>(null);
  if (!idRef.current) {
    nextModalId += 1;
    idRef.current = `fugue-modal-${nextModalId}`;
  }
  const modalId = idRef.current;

  const onRequestCloseRef = useRef(onRequestClose);
  onRequestCloseRef.current = onRequestClose;

  useEffect(() => {
    if (!usePortal || !portal) return;
    if (visible) {
      portal.mount(modalId, children);
    } else {
      portal.unmount(modalId);
    }
  }, [usePortal, portal, modalId, visible, children]);

  useEffect(() => {
    if (!usePortal || !portal) return;
    return () => {
      portal.unmount(modalId);
    };
  }, [usePortal, portal, modalId]);

  useEffect(() => {
    if (!usePortal || Platform.OS === 'ios' || !visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const handler = onRequestCloseRef.current;
      handler?.({} as Parameters<NonNullable<ModalProps['onRequestClose']>>[0]);
      return true;
    });
    return () => sub.remove();
  }, [usePortal, visible]);

  if (usePortal) {
    return null;
  }

  return <Modal {...props} />;
}

const styles = StyleSheet.create({
  portalHost: {
    zIndex: 120,
    elevation: 120
  }
});
