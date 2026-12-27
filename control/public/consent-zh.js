/** What asks for that consent, in Chinese, for whoever reads it better: a parent, often. The rest of the page is in English. */
export const ZH = {
  'su-first': n => `${n}，你好，请先确认是你本人`, 'su-device': () => '请使用你开播时要用的设备，之后不能更换。',
  'su-auto': () => '系统会用人脸识别技术，将现拍的两张照片与你的资料照片比对，并确认镜头前是你本人。无法判断时，由管理员查看。现拍的照片会在两小时内删除。',
  'su-manual': () => '管理员会将现拍的两张照片与你的资料照片比对。现拍的照片会在两小时内删除。',
  'su-parent': () => '我未满 14 周岁，我的父母或监护人同意以上内容。', 'su-age': () => '我已满 14 周岁，或者我的父母或监护人同意以上内容。',
  'su-agree': () => '我同意，开始验证', 'su-ask': () => '改由管理员验证',
};
