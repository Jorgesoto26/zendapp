import { useRef, useEffect } from 'react';
import { Animated, Dimensions, Easing, PanResponder } from 'react-native';

const SCREEN_WIDTH = Dimensions.get('window').width || 360;

/**
 * Hook reutilizable para cambiar entre secciones mediante desplazamiento horizontal fluido.
 * Acompaña el dedo durante el gesto y anima la transición (slide + fade) con useNativeDriver.
 */
export function useHorizontalSwipe({ keys, currentKey, onChange, enabled = true }) {
  const translateX = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const prevKeyRef = useRef(currentKey);
  const swipeAnimatingRef = useRef(false);

  const latestRef = useRef({ keys, currentKey, onChange, enabled });
  latestRef.current = { keys, currentKey, onChange, enabled };

  // Animación suave también al cambiar de pestaña tocando el botón
  useEffect(() => {
    if (prevKeyRef.current === currentKey) return;
    const prevIdx = Array.isArray(keys) ? keys.indexOf(prevKeyRef.current) : -1;
    const nextIdx = Array.isArray(keys) ? keys.indexOf(currentKey) : -1;
    prevKeyRef.current = currentKey;

    if (swipeAnimatingRef.current) {
      swipeAnimatingRef.current = false;
      return;
    }

    const dir = prevIdx !== -1 && nextIdx !== -1 ? (nextIdx > prevIdx ? 1 : -1) : 1;
    translateX.setValue(dir * 26);
    opacity.setValue(0.35);

    Animated.parallel([
      Animated.timing(translateX, {
        toValue: 0,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [currentKey, keys, translateX, opacity]);

  const resetPosition = () => {
    Animated.parallel([
      Animated.spring(translateX, {
        toValue: 0,
        tension: 90,
        friction: 11,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gestureState) => {
        const { enabled: isEnabled, keys: kList, currentKey: cur } = latestRef.current;
        if (!isEnabled || !Array.isArray(kList) || kList.length < 2) return false;
        const { dx, dy } = gestureState;
        if (Math.abs(dx) < 16 || Math.abs(dx) <= Math.abs(dy) * 1.4) return false;
        const idx = kList.indexOf(cur);
        if (idx === -1) return false;
        if (dx > 0 && idx === 0) return false;
        if (dx < 0 && idx === kList.length - 1) return false;
        return true;
      },
      onPanResponderMove: (_, gestureState) => {
        const { dx } = gestureState;
        const damped = Math.max(-SCREEN_WIDTH * 0.25, Math.min(SCREEN_WIDTH * 0.25, dx * 0.35));
        translateX.setValue(damped);
        const nextOpacity = Math.max(0.55, 1 - Math.abs(dx) / (SCREEN_WIDTH * 1.2));
        opacity.setValue(nextOpacity);
      },
      onPanResponderRelease: (_, gestureState) => {
        const { keys: kList, currentKey: cur, onChange: cb } = latestRef.current;
        if (!Array.isArray(kList) || typeof cb !== 'function') {
          resetPosition();
          return;
        }
        const idx = kList.indexOf(cur);
        if (idx === -1) {
          resetPosition();
          return;
        }
        const { dx, vx } = gestureState;
        const isSwipeLeft = dx < -45 || (dx < -18 && vx < -0.28);
        const isSwipeRight = dx > 45 || (dx > 18 && vx > 0.28);

        if (isSwipeLeft && idx < kList.length - 1) {
          swipeAnimatingRef.current = true;
          Animated.parallel([
            Animated.timing(translateX, {
              toValue: -28,
              duration: 85,
              easing: Easing.out(Easing.quad),
              useNativeDriver: true,
            }),
            Animated.timing(opacity, {
              toValue: 0,
              duration: 85,
              useNativeDriver: true,
            }),
          ]).start(() => {
            opacity.setValue(0);
            translateX.setValue(28);
            cb(kList[idx + 1]);
            requestAnimationFrame(() => {
              Animated.parallel([
                Animated.timing(translateX, {
                  toValue: 0,
                  duration: 185,
                  easing: Easing.out(Easing.cubic),
                  useNativeDriver: true,
                }),
                Animated.timing(opacity, {
                  toValue: 1,
                  duration: 185,
                  easing: Easing.out(Easing.cubic),
                  useNativeDriver: true,
                }),
              ]).start();
            });
          });
        } else if (isSwipeRight && idx > 0) {
          swipeAnimatingRef.current = true;
          Animated.parallel([
            Animated.timing(translateX, {
              toValue: 28,
              duration: 85,
              easing: Easing.out(Easing.quad),
              useNativeDriver: true,
            }),
            Animated.timing(opacity, {
              toValue: 0,
              duration: 85,
              useNativeDriver: true,
            }),
          ]).start(() => {
            opacity.setValue(0);
            translateX.setValue(-28);
            cb(kList[idx - 1]);
            requestAnimationFrame(() => {
              Animated.parallel([
                Animated.timing(translateX, {
                  toValue: 0,
                  duration: 185,
                  easing: Easing.out(Easing.cubic),
                  useNativeDriver: true,
                }),
                Animated.timing(opacity, {
                  toValue: 1,
                  duration: 185,
                  easing: Easing.out(Easing.cubic),
                  useNativeDriver: true,
                }),
              ]).start();
            });
          });
        } else {
          resetPosition();
        }
      },
      onPanResponderTerminate: () => {
        resetPosition();
      },
    })
  ).current;

  return {
    panHandlers: panResponder.panHandlers,
    animatedStyle: {
      opacity,
      transform: [{ translateX }],
    },
  };
}
