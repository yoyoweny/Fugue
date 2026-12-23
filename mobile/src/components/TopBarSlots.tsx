import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_SPACING, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../utils/native-bridge';
import { HoverablePressable } from './HoverablePressable';
import {
  DrawerMenuIcon,
  NewChatIcon,
  PanelLeftIcon,
  PanelRightIcon
} from './MobileIcons';
import type { TopBarActionVisibility } from './top-bar-model';

export function TopBarLeftSlot({
  actions,
  palette,
  t,
  hapticsEnabled,
  leftSidebarOpen,
  isCurrentChatEmpty,
  hasBackgroundApproval,
  onOpenDrawer,
  onToggleLeftSidebar,
  onNewChat
}: {
  actions: TopBarActionVisibility;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  leftSidebarOpen: boolean;
  isCurrentChatEmpty: boolean;
  hasBackgroundApproval: boolean;
  onOpenDrawer: () => void;
  onToggleLeftSidebar?: () => void;
  onNewChat: () => void;
}) {
  if (actions.showMobileDrawerButton) {
    return (
      <Pressable
        onPress={() => {
          triggerSelectionHaptic(hapticsEnabled);
          onOpenDrawer();
        }}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Open workspace drawer"
        style={({ pressed }) => [
          slotStyles.circleBtn,
          { backgroundColor: pressed ? palette.pressed : 'transparent' }
        ]}
      >
        <DrawerMenuIcon size={20} color={palette.inkPrimary} />
        {hasBackgroundApproval ? (
          <View
            style={[
              slotStyles.approvalAlertDot,
              { backgroundColor: palette.amber, borderColor: palette.canvas }
            ]}
          />
        ) : null}
      </Pressable>
    );
  }

  return (
    <View style={slotStyles.splitLeftCluster}>
      <HoverablePressable
        onPress={() => {
          triggerSelectionHaptic(hapticsEnabled);
          onToggleLeftSidebar?.();
        }}
        hitSlop={6}
        hoverColor={palette.pressed}
        pressedColor={palette.pressed}
        accessibilityRole="button"
        accessibilityLabel={t.workbenchLeftSidebarToggleLabel}
        style={slotStyles.circleBtn}
      >
        <PanelLeftIcon
          size={19}
          color={leftSidebarOpen ? palette.inkPrimary : palette.inkSecondary}
        />
        {hasBackgroundApproval ? (
          <View
            style={[
              slotStyles.approvalAlertDot,
              { backgroundColor: palette.amber, borderColor: palette.canvas }
            ]}
          />
        ) : null}
      </HoverablePressable>

      {actions.showLeftNewChatButton ? (
        <HoverablePressable
          disabled={isCurrentChatEmpty}
          onPress={() => {
            triggerLightImpactHaptic(hapticsEnabled);
            onNewChat();
          }}
          hitSlop={6}
          hoverColor={!isCurrentChatEmpty ? palette.pressed : undefined}
          pressedColor={!isCurrentChatEmpty ? palette.pressed : undefined}
          accessibilityRole="button"
          accessibilityLabel={t.newSession}
          accessibilityState={{ disabled: isCurrentChatEmpty }}
          style={{
            ...slotStyles.circleBtn,
            opacity: isCurrentChatEmpty ? (palette.isDark ? 0.56 : 0.48) : 1
          }}
        >
          <NewChatIcon
            size={18}
            color={isCurrentChatEmpty ? palette.inkMuted : palette.inkPrimary}
          />
        </HoverablePressable>
      ) : null}
    </View>
  );
}

export function TopBarRightSlot({
  actions,
  palette,
  t,
  hapticsEnabled,
  rightWorkbenchOpen,
  workbenchBadgeCount,
  isRunning,
  isCurrentChatEmpty,
  pulseDotStyle,
  onToggleRightWorkbench,
  onNewChat
}: {
  actions: TopBarActionVisibility;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  rightWorkbenchOpen: boolean;
  workbenchBadgeCount: number;
  isRunning: boolean;
  isCurrentChatEmpty: boolean;
  pulseDotStyle: StyleProp<ViewStyle>;
  onToggleRightWorkbench?: () => void;
  onNewChat: () => void;
}) {
  if (actions.showRightNewChatButton) {
    return (
      <Pressable
        disabled={isCurrentChatEmpty}
        onPress={() => {
          triggerLightImpactHaptic(hapticsEnabled);
          onNewChat();
        }}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.newSession}
        accessibilityState={{ disabled: isCurrentChatEmpty }}
        style={({ pressed }) => [
          slotStyles.circleBtn,
          {
            backgroundColor: !isCurrentChatEmpty && pressed ? palette.pressed : 'transparent',
            opacity: isCurrentChatEmpty ? (palette.isDark ? 0.78 : 0.68) : 1
          }
        ]}
      >
        <NewChatIcon
          size={19}
          color={
            isCurrentChatEmpty
              ? palette.isDark
                ? palette.inkSecondary
                : palette.inkMuted
              : palette.inkPrimary
          }
        />
      </Pressable>
    );
  }

  return (
    <HoverablePressable
      onPress={() => {
        triggerSelectionHaptic(hapticsEnabled);
        onToggleRightWorkbench?.();
      }}
      hitSlop={6}
      hoverColor={rightWorkbenchOpen ? palette.accentSoft : palette.pressed}
      pressedColor={rightWorkbenchOpen ? palette.accentSoft : palette.pressed}
      accessibilityRole="button"
      accessibilityLabel={t.workbenchToggleLabel}
      accessibilityState={{ selected: rightWorkbenchOpen }}
      style={{
        ...slotStyles.circleBtn,
        backgroundColor: rightWorkbenchOpen ? palette.accentSoft : 'transparent'
      }}
    >
      <PanelRightIcon
        size={19}
        color={
          rightWorkbenchOpen
            ? palette.accentTint
            : workbenchBadgeCount > 0 || isRunning
              ? palette.inkPrimary
              : palette.inkSecondary
        }
      />
      {!rightWorkbenchOpen && (isRunning || workbenchBadgeCount > 0) ? (
        <Animated.View
          style={[
            slotStyles.workbenchIndicatorDot,
            {
              backgroundColor: isRunning ? palette.emerald : palette.accentTint,
              borderColor: palette.canvas
            },
            isRunning ? pulseDotStyle : null
          ]}
        />
      ) : null}
    </HoverablePressable>
  );
}

const slotStyles = StyleSheet.create({
  circleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  splitLeftCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    flexShrink: 0
  },
  approvalAlertDot: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5
  },
  workbenchIndicatorDot: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5
  }
});
