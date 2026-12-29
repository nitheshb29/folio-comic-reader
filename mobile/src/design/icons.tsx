import React from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Svg, {
  Circle,
  Defs,
  G,
  Path,
  Pattern,
  Rect,
  type SvgProps,
} from "react-native-svg";
import { colors, layout } from "./tokens";

export type IconProps = {
  size?: number;
  color?: string;
  strokeWidth?: number;
  mirrored?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
};

/**
 * Exact Lucide v1.96.0 path/circle definitions used by Folio (`src/main.ts` & `index.html`).
 */
export const LUCIDE_ICON_PATHS = {
  plus: ["M5 12h14", "M12 5v14"],
  minus: ["M5 12h14"],
  circleHelp: ["M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5", "M12 17h.01"],
  arrowLeft: ["m12 19-7-7 7-7", "M19 12H5"],
  chevronDown: ["m6 9 6 6 6-6"],
  chevronLeft: ["m15 18-6-6 6-6"],
  chevronRight: ["m9 18 6-6-6-6"],
  trash2: [
    "M10 11v6",
    "M14 11v6",
    "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
    "M3 6h18",
    "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  ],
  close: ["M18 6 6 18", "m6 6 12 12"],
} as const;

function renderStrokeIcon(
  paths: readonly string[],
  {
    size = layout.iconSize,
    color = colors.ink,
    strokeWidth = 2,
    mirrored = false,
    style,
    accessibilityLabel,
  }: IconProps,
  extra?: React.ReactNode,
) {
  const strokeProps = {
    stroke: color,
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none" as const,
  };

  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      accessibilityLabel={accessibilityLabel}
      style={[mirrored ? { transform: [{ scaleX: -1 }] } : undefined, style]}
    >
      {extra}
      {paths.map((d) => (
        <Path key={d} d={d} {...strokeProps} />
      ))}
    </Svg>
  );
}

export function PlusIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.plus, props);
}

export function MinusIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.minus, props);
}

export function CircleHelpIcon(props: IconProps) {
  const {
    color = colors.ink,
    strokeWidth = 2,
  } = props;
  return renderStrokeIcon(
    LUCIDE_ICON_PATHS.circleHelp,
    props,
    <Circle
      cx={12}
      cy={12}
      r={10}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />,
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.arrowLeft, props);
}

export function ChevronDownIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.chevronDown, props);
}

export function ChevronLeftIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.chevronLeft, props);
}

export function ChevronRightIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.chevronRight, props);
}

export function Trash2Icon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.trash2, props);
}

export function CloseIcon(props: IconProps) {
  return renderStrokeIcon(LUCIDE_ICON_PATHS.close, props);
}

export type FolioMarkProps = {
  size?: number;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
};

/**
 * 1:1 port of `public/mark.svg`.
 */
export function FolioMark({
  size = layout.brandMarkSize,
  style,
  accessibilityLabel,
}: FolioMarkProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      accessibilityLabel={accessibilityLabel}
      style={style}
    >
      <Rect width={64} height={64} rx={14} fill={colors.brandMark} />
      <Path
        fill={colors.white}
        d="M14 13h19l-8 38H14zm23 0h14v12H34zm-4 16h18v9H31zm-3 13h21v9H28z"
      />
    </Svg>
  );
}

const SPARK_PATH =
  "M0 -13 Q1 -1 10 0Q1 1 0 13Q-1 1 -10 0Q-1 -1 0 -13";

export type OrbitIllustrationProps = Omit<SvgProps, "viewBox"> & {
  width?: number;
  height?: number;
};

/**
 * 1:1 port of `public/orbit.svg` for the empty library state.
 */
export function OrbitIllustration({
  width = layout.orbitMaxWidth,
  height = Math.round(width / layout.orbitAspectRatio),
  ...props
}: OrbitIllustrationProps) {
  const stroke = {
    stroke: colors.orbitStroke,
    strokeWidth: 3,
    strokeLinejoin: "round" as const,
  };

  return (
    <Svg width={width} height={height} viewBox="0 0 440 216" {...props}>
      <Defs>
        <Pattern
          id="folio-orbit-dots"
          width={5}
          height={5}
          patternUnits="userSpaceOnUse"
        >
          <Circle cx={2} cy={2} r={1} fill={colors.orbitDot} />
        </Pattern>
      </Defs>
      <G {...stroke} fill={colors.white}>
        <Path
          {...stroke}
          fill={colors.orbitLavender}
          d="M38 42H169L136 180H15z"
        />
        <Path
          {...stroke}
          fill="url(#folio-orbit-dots)"
          d="M18 169l122-86-11 87z"
        />
        <Path
          {...stroke}
          fill={colors.orbitStroke}
          d="M181 42h129l-32 138H148z"
        />
        <Path
          {...stroke}
          fill={colors.orbitAmber}
          d="M322 42h105l-24 138H290z"
        />
        <Path
          fill="url(#folio-orbit-dots)"
          stroke="none"
          d="M324 45h100l-10 57-118 70z"
        />
        <Circle cx={84} cy={97} r={26} fill={colors.orbitAmber} {...stroke} />
        <Path
          {...stroke}
          fill={colors.white}
          d="M58 96C-8 147 167 81 107 86c41-18 35 4-15 21s-78 14-34-11Z"
        />
        <Path
          {...stroke}
          fill={colors.white}
          d="M317 136l65-62-42 61 40-19-73 50 31-37Z"
        />
        <G transform="translate(217, 103) rotate(-13)">
          <Path
            {...stroke}
            fill={colors.orbitPurple}
            d="M-82 -55l77 11 84-9v111L2 72l-84-16Z"
          />
          <Path
            {...stroke}
            fill={colors.white}
            d="M-77 -61q55-4 76 16 30-19 74-16V51Q20 50 0 65q-19-15-77-15Z"
          />
          <Path {...stroke} fill={colors.white} d="M0-44v109" />
          <Path
            {...stroke}
            fill={colors.orbitPurpleLight}
            d="M-68-50l58 10v49L-68 0zm77 11 55-11v37L9-4z"
          />
          <Path
            {...stroke}
            fill={colors.orbitAmber}
            d="M-49-3l11-31 16 35zM10 5l54-8v43l-54 9Z"
          />
          <Path
            {...stroke}
            fill="url(#folio-orbit-dots)"
            d="M-68 10l21 4v26l-21-3zm29 5 29 5v28l-29-8z"
          />
          <Circle cx={41} cy={19} r={12} fill={colors.white} {...stroke} />
          <Path {...stroke} fill="none" d="M25-20l13-14 14 8" />
        </G>
        <Path
          {...stroke}
          d={SPARK_PATH}
          transform="translate(149, 21)"
          fill={colors.orbitAmber}
        />
        <Path
          {...stroke}
          d={SPARK_PATH}
          transform="translate(297, 193)"
          fill={colors.orbitPurple}
        />
        <Path
          {...stroke}
          d={SPARK_PATH}
          transform="translate(385, 63)"
          fill={colors.white}
        />
        <Path
          {...stroke}
          fill={colors.white}
          d="M89 141l37-14m-33 29 32-17m174-86 15-23m-7 32 28-16"
        />
      </G>
    </Svg>
  );
}
