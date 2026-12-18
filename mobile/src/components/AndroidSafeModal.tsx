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
}

const ModalPortalContext = createContext<ModalPortalContextValue | null>(null);

let nextModalId = 0;

/**
 * Root-window overlay host for Android modals so status bar icons obey the main
 * Activity StatusBar theme instead of Android Dialog's forced dark chrome.
 */
export function ModalPortalProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<Array<{ id: string; node: React.ReactNode }>>([]);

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

  const value = useMemo(() => ({ mount, unmount }), [mount, unmount]);

  return (
    <ModalPortalContext.Provider value={value}>
      {children}
      {Platform.OS !== 'ios' && entries.length > 0 ? (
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
 * Renders an in-window portal on Android (preserving light status bar icons in Dark Mode
 * and LIFO hardware back support) while delegating to native React Native `<Modal>` on iOS.
 */
export function AndroidSafeModal(props: ModalProps) {
  const { visible, children, onRequestClose } = props;
  const portal = useContext(ModalPortalContext);
  const useAndroidPortal = Platform.OS !== 'ios' && portal !== null;

  const idRef = useRef<string | null>(null);
  if (!idRef.current) {
    nextModalId += 1;
    idRef.current = `fugue-modal-${nextModalId}`;
  }
  const modalId = idRef.current;

  const onRequestCloseRef = useRef(onRequestClose);
  onRequestCloseRef.current = onRequestClose;

  useEffect(() => {
    if (!useAndroidPortal || !portal) return;
    if (visible) {
      portal.mount(modalId, children);
    } else {
      portal.unmount(modalId);
    }
  }, [useAndroidPortal, portal, modalId, visible, children]);

  useEffect(() => {
    if (!useAndroidPortal || !portal) return;
    return () => {
      portal.unmount(modalId);
    };
  }, [useAndroidPortal, portal, modalId]);

  useEffect(() => {
    if (!useAndroidPortal || !visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const handler = onRequestCloseRef.current;
      handler?.({} as Parameters<NonNullable<ModalProps['onRequestClose']>>[0]);
      return true;
    });
    return () => sub.remove();
  }, [useAndroidPortal, visible]);

  if (useAndroidPortal) {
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
