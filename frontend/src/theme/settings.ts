/** Default theme settings */
export const themeSettings: App.Theme.ThemeSetting = {
  themeScheme: 'light',
  grayscale: false,
  colourWeakness: false,
  recommendColor: false,
  themeColor: '#155EEF',
  otherColor: {
    info: '#155EEF',
    success: '#0E9F6E',
    warning: '#EA580C',
    error: '#DC2626'
  },
  isInfoFollowPrimary: true,
  resetCacheStrategy: 'close',
  layout: {
    mode: 'vertical',
    scrollMode: 'content',
    reverseHorizontalMix: false
  },
  page: {
    animate: true,
    animateMode: 'fade-slide'
  },
  header: {
    height: 56,
    breadcrumb: {
      visible: true,
      showIcon: true
    },
    multilingual: {
      visible: false
    }
  },
  tab: {
    visible: true,
    cache: true,
    height: 38,
    mode: 'chrome'
  },
  fixedHeaderAndTab: true,
  sider: {
    inverted: false,
    width: 216,
    collapsedWidth: 64,
    mixWidth: 90,
    mixCollapsedWidth: 64,
    mixChildMenuWidth: 200
  },
  footer: {
    visible: true,
    fixed: false,
    height: 48,
    right: true
  },
  watermark: {
    visible: false,
    text: '漆账本 PAINTLEDGER'
  },
  tokens: {
    light: {
      colors: {
        container: 'rgb(255, 255, 255)',
        layout: 'rgb(242, 245, 249)',
        inverted: 'rgb(11, 21, 38)',
        'base-text': 'rgb(11, 21, 38)'
      },
      boxShadow: {
        header: '0 1px 0 rgb(228, 234, 242)',
        sider: '1px 0 0 rgb(228, 234, 242)',
        tab: '0 1px 0 rgb(228, 234, 242)'
      }
    },
    dark: {
      colors: {
        container: 'rgb(17, 28, 46)',
        layout: 'rgb(11, 21, 38)',
        'base-text': 'rgb(230, 237, 247)'
      },
      boxShadow: {
        header: '0 1px 0 rgb(30, 44, 66)',
        sider: '1px 0 0 rgb(30, 44, 66)',
        tab: '0 1px 0 rgb(30, 44, 66)'
      }
    }
  }
};

/**
 * Override theme settings
 *
 * If publish new version, use `overrideThemeSettings` to override certain theme settings
 */
export const overrideThemeSettings: Partial<App.Theme.ThemeSetting> = {};
