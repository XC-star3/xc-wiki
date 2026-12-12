import React from 'react';

export interface XcLogoIconProps {
  size?: number;
  className?: string;
}

/**
 * Geometric XC brand icon matching docs/design/xc-robot-icon.svg.
 * Klein Blue #002EA6 backing with #FFFFFF stroke geometry.
 */
export const XcLogoIcon: React.FC<XcLogoIconProps> = ({ size = 28, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 108 108"
    width={size}
    height={size}
    className={className}
    aria-hidden="true"
  >
    <rect width="108" height="108" fill="#002EA6" />
    <path
      fill="#ffffff"
      d="M25,36L35,36L43,47L51,36L61,36L48,54L61,72L51,72L43,61L35,72L25,72L38,54Z M67,36L83,36L83,44L71,44L63,54L71,64L83,64L83,72L67,72L52,54Z"
    />
  </svg>
);
