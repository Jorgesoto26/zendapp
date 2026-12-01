// src/screens/payments/components/ReorderTramitadosModal.js
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  PanResponder,
  Platform,
  Animated,
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import { zendapp } from '../../../theme/zendappTheme';

const ROW_HEIGHT = 48;
const ROW_GAP = 6;
const STEP_HEIGHT = ROW_HEIGHT + ROW_GAP;

export default function ReorderTramitadosModal({ visible, clients = [], onClose, onSave }) {
  const [items, setItems] = useState([]);
  const [activeIndex, setActiveIndex] = useState(null);
  const [targetIndex, setTargetIndex] = useState(null);
  const [saving, setSaving] = useState(false);

  const itemsRef = useRef([]);
  const activeIndexRef = useRef(null);
  const targetIndexRef = useRef(null);
  const holdTimerRef = useRef(null);
  const dragY = useRef(new Animated.Value(0)).current;
  const dragScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (visible) {
      const initial = (clients || [])
        .filter((c) => Number(c.saldo) > 0)
        .map((c) => ({
          id: c.id,
          name: c.name || `${c.nombreUno || ''} ${c.apellidoUno || ''}`.trim() || 'Cliente',
          alias: c.alias || '',
        }));
      setItems(initial);
      itemsRef.current = initial;
      setActiveIndex(null);
      setTargetIndex(null);
      activeIndexRef.current = null;
      targetIndexRef.current = null;
      dragY.setValue(0);
      dragScale.setValue(1);
    }
  }, [visible, clients, dragY, dragScale]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  // PanResponder único y estable que no se destruye durante el arrastre
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => activeIndexRef.current !== null,
      onMoveShouldSetPanResponder: () => activeIndexRef.current !== null,
      onPanResponderMove: (_, gestureState) => {
        const startIdx = activeIndexRef.current;
        if (startIdx === null) return;

        dragY.setValue(gestureState.dy);

        const offsetSlots = Math.round(gestureState.dy / STEP_HEIGHT);
        const maxIdx = Math.max(0, itemsRef.current.length - 1);
        const nextTarget = Math.max(0, Math.min(maxIdx, startIdx + offsetSlots));

        if (nextTarget !== targetIndexRef.current) {
          targetIndexRef.current = nextTarget;
          setTargetIndex(nextTarget);
        }
      },
      onPanResponderRelease: () => {
        clearHoldTimer();
        const fromIdx = activeIndexRef.current;
        const toIdx = targetIndexRef.current;

        if (fromIdx !== null && toIdx !== null && fromIdx !== toIdx) {
          const updated = [...itemsRef.current];
          const [moved] = updated.splice(fromIdx, 1);
          updated.splice(toIdx, 0, moved);
          itemsRef.current = updated;
          setItems(updated);
        }

        dragY.setValue(0);
        dragScale.setValue(1);
        activeIndexRef.current = null;
        targetIndexRef.current = null;
        setActiveIndex(null);
        setTargetIndex(null);
      },
      onPanResponderTerminate: () => {
        clearHoldTimer();
        dragY.setValue(0);
        dragScale.setValue(1);
        activeIndexRef.current = null;
        targetIndexRef.current = null;
        setActiveIndex(null);
        setTargetIndex(null);
      },
    })
  ).current;

  const handlePressInHandle = (index) => {
    clearHoldTimer();
    holdTimerRef.current = setTimeout(() => {
      dragY.setValue(0);
      activeIndexRef.current = index;
      targetIndexRef.current = index;
      setActiveIndex(index);
      setTargetIndex(index);
      Animated.spring(dragScale, {
        toValue: 1.03,
        friction: 7,
        useNativeDriver: true,
      }).start();
    }, 350);
  };

  const handlePressOutHandle = () => {
    if (activeIndexRef.current === null) {
      clearHoldTimer();
    }
  };

  const handleSavePress = async () => {
    setSaving(true);
    try {
      await onSave?.(itemsRef.current);
      onClose?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.handleBar} />
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Ordenar Ruta (Tramitados)</Text>
              <Text style={styles.subtitle}>
                Mantén presionados los puntos (⋮⋮) y desliza arriba o abajo
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Icon name="times" size={18} color="#98A2B3" />
            </TouchableOpacity>
          </View>

          <View {...panResponder.panHandlers} style={{ maxHeight: 420 }}>
            <ScrollView
              scrollEnabled={activeIndex === null}
              showsVerticalScrollIndicator={true}
              style={styles.listScroll}
            >
              {items.map((item, idx) => {
                const isActive = activeIndex === idx;
                const isTarget = activeIndex !== null && targetIndex === idx && !isActive;
                return (
                  <Animated.View
                    key={String(item.id)}
                    style={[
                      styles.row,
                      isTarget && styles.rowTarget,
                      isActive && styles.rowActive,
                      isActive && {
                        transform: [{ translateY: dragY }, { scale: dragScale }],
                        zIndex: 99,
                        elevation: 8,
                      },
                    ]}
                  >
                    <Text style={styles.indexNum}>{idx + 1}</Text>
                    <View style={styles.nameWrap}>
                      <Text style={styles.nameText} numberOfLines={1}>
                        {item.name}
                        {item.alias ? (
                          <Text style={styles.aliasText}> ({item.alias})</Text>
                        ) : null}
                      </Text>
                    </View>
                    <TouchableOpacity
                      activeOpacity={0.7}
                      onPressIn={() => handlePressInHandle(idx)}
                      onPressOut={handlePressOutHandle}
                      style={styles.dragHandle}
                    >
                      <View style={styles.dotsCol}>
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                      </View>
                      <View style={styles.dotsCol}>
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                        <View style={[styles.dot, isActive && styles.dotActive]} />
                      </View>
                    </TouchableOpacity>
                  </Animated.View>
                );
              })}
            </ScrollView>
          </View>

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={saving}>
              <Text style={styles.cancelText}>Cancelar</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSavePress} disabled={saving}>
              <Text style={styles.saveText}>{saving ? 'Guardando...' : 'Guardar Orden'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(16, 24, 40, 0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 30 : 18,
    maxHeight: '82%',
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D0D5DD',
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EAECF0',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: zendapp.colors.carbon,
  },
  subtitle: {
    fontSize: 11,
    color: '#667085',
    marginTop: 2,
  },
  listScroll: {
    marginTop: 8,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#EAECF0',
    backgroundColor: '#F8F9FA',
    marginBottom: ROW_GAP,
  },
  rowTarget: {
    borderColor: '#3B82F6',
    borderStyle: 'dashed',
    backgroundColor: '#EFF6FF',
  },
  rowActive: {
    backgroundColor: '#FEF2F2',
    borderColor: zendapp.colors.primary,
    borderWidth: 1.5,
  },
  indexNum: {
    width: 24,
    fontSize: 12,
    fontWeight: '700',
    color: '#667085',
  },
  nameWrap: {
    flex: 1,
    paddingRight: 8,
  },
  nameText: {
    fontSize: 13,
    fontWeight: '700',
    color: zendapp.colors.carbon,
  },
  aliasText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#667085',
  },
  dragHandle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dotsCol: {
    gap: 3,
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#98A2B3',
  },
  dotActive: {
    backgroundColor: zendapp.colors.primary,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#EAECF0',
  },
  cancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#F2F4F7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: zendapp.colors.carbon,
  },
  saveBtn: {
    flex: 1.5,
    height: 44,
    borderRadius: 10,
    backgroundColor: zendapp.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
