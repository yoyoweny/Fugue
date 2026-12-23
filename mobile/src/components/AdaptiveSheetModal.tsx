import React, { createContext, useContext } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
import {
  resolveAdaptiveDialogMetrics,
  STUDIO_METRICS,
  type AdaptiveDialogKind,
  type StudioPalette
} from '../theme/monochrome-studio';

const AdaptiveDialogModeContext = createContext(false);

export function useIsCenteredDialog(): boolean {
  return useContext(AdaptiveDialogModeContext);
}

export interface AdaptiveSheetModalProps {
  visible: boolean;
  onClose: () => void;
  palette: StudioPalette;
  dialogKind: AdaptiveDialogKind;
  keyboardAvoiding?: boolean;
  fillHeightOnDialog?: boolean;
  showGrabberOnPhone?: boolean;
  backgroundColor?: string;
  sheetStyle?: StyleProp<ViewStyle>;
  dialogStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

/**
 * Adaptive modal container:
 * - Phone (`< 768pt`): anchored bottom sheet with optional drag grabber and slide transition.
 * - iPad / Mac (`>= 768pt`): centered floating dialog (`borderRadius: 20pt`, capped max dimensions,
 *   no grabber, crisp 1px specular top edge & elevated shadow).
 */
export function AdaptiveSheetModal({
  visible,
  onClose,
  palette,
  dialogKind,
  keyboardAvoiding = true,
  fillHeightOnDialog = false,
  showGrabberOnPhone = true,
  backgroundColor,
  sheetStyle,
  dialogStyle,
  children
}: AdaptiveSheetModalProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const metrics = resolveAdaptiveDialogMetrics(width, height, dialogKind);
  const surfaceBg = backgroundColor ?? palette.rail;

  const containerStyle: StyleProp<ViewStyle> = metrics.isCenteredDialog
    ? [
        styles.centeredDialog,
        palette.isDark ? STUDIO_METRICS.composerShadowDark : STUDIO_METRICS.composerShadowLight,
        {
          width: metrics.maxWidth,
          maxWidth: metrics.maxWidth,
          maxHeight: metrics.maxHeight,
          ...(fillHeightOnDialog ? { height: metrics.maxHeight } : {}),
          borderRadius: metrics.borderRadius,
          backgroundColor: surfaceBg,
          borderColor: palette.hairlineStrong,
          borderTopColor: palette.specularTopEdge
        },
        dialogStyle
      ]
    : [
        styles.phoneSheet,
        {
          maxHeight: metrics.maxHeight,
          backgroundColor: surfaceBg,
          borderTopColor: palette.specularTopEdge
        },
        sheetStyle
      ];

  const card = (
    <AdaptiveDialogModeContext.Provider value={metrics.isCenteredDialog}>
      <View
        style={[
          styles.modalRoot,
          metrics.isCenteredDialog ? styles.modalRootCentered : styles.modalRootBottom
        ]}
      >
        <Pressable
          style={[styles.scrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />
        <View style={containerStyle}>
          {!metrics.isCenteredDialog && showGrabberOnPhone ? (
            <View style={styles.handleRow}>
              <View style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]} />
            </View>
          ) : null}
          {children}
          {!metrics.isCenteredDialog && insets.bottom > 0 ? null : null}
        </View>
      </View>
    </AdaptiveDialogModeContext.Provider>
  );

  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType={metrics.isCenteredDialog ? 'fade' : 'slide'}
      onRequestClose={onClose}
    >
      {keyboardAvoiding ? (
        <KeyboardAvoidingView
          style={styles.flexOne}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {card}
        </KeyboardAvoidingView>
      ) : (
        card
      )}
    </AndroidSafeModal>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  modalRoot: { flex: 1 },
  modalRootBottom: { justifyContent: 'flex-end' },
  modalRootCentered: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  scrim: { ...StyleSheet.absoluteFillObject },
  phoneSheet: {
    width: '100%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  centeredDialog: {
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  handleRow: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  }
});
