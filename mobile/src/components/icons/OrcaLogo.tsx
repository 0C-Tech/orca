import Svg, { Rect, Text as SvgText } from 'react-native-svg'
import app from '../../../app.json'

type Props = {
  size?: number
}

/** 0tan logo: blue rounded square with a white 0tan wordmark. */
export function OrcaLogo({ size = 24 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Rect x="0" y="0" width="64" height="64" rx="14" fill="#1662EB" />
      <SvgText
        x="32"
        y="41"
        textAnchor="middle"
        fontFamily="System"
        fontWeight="700"
        fontSize="19"
        fill="#FFFFFF"
      >
        {app.expo.name}
      </SvgText>
    </Svg>
  )
}
