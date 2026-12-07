import { randomInt } from 'crypto';

/**
 * Transfer content that reads like a personal transfer, e.g.
 * "ngo van toan chuyen khoan". The name is the order's key: the webhook finds
 * the open order whose name is in the content.
 *
 * Given names here never overlap with server_user_udemy's list (Buy Udemy
 * Course), since both servers get every transfer on the shared account.
 */
// prettier-ignore
const SURNAMES = [
  'nguyen', 'tran', 'le', 'pham', 'hoang', 'huynh', 'phan', 'vu', 'vo',
  'dang', 'bui', 'do', 'ho', 'ngo', 'duong', 'ly',
];
// prettier-ignore
const MIDDLE_NAMES = [
  'van', 'thi', 'minh', 'duc', 'thanh', 'quoc', 'ngoc', 'hoang', 'huu',
  'gia', 'anh', 'xuan', 'kim', 'bao', 'thu', 'hai',
];
// prettier-ignore
export const GIVEN_NAMES = [
  'binh', 'cuong', 'dung', 'giang', 'hanh', 'hieu', 'hung', 'khanh', 'khoa',
  'lam', 'linh', 'long', 'mai', 'nam', 'nga', 'nhung', 'phong', 'phuc',
  'quan', 'quang', 'son', 'tam', 'thao', 'thang', 'toan', 'trang', 'tuan',
  'tung', 'uyen', 'viet', 'vinh', 'yen', 'hoa', 'hien', 'duy', 'dat',
  'khang', 'kiet', 'loc', 'nhan',
];

export const TRANSFER_SUFFIX = 'chuyen khoan';

const pick = (list: string[]) => list[randomInt(list.length)];

/** e.g. "ngo van toan chuyen khoan" (16 x 16 x 40 names). */
export function randomTransferNote(): string {
  return `${pick(SURNAMES)} ${pick(MIDDLE_NAMES)} ${pick(GIVEN_NAMES)} ${TRANSFER_SUFFIX}`;
}

/**
 * Lowercase ASCII letters and digits only, so "NGO VAN TOAN CHUYEN KHOAN",
 * "Ngô Văn Toàn chuyển khoản" and "MBVCB.123.ngovantoanchuyenkhoan" compare
 * alike whatever the bank did to spaces, case and accents.
 */
export function compactText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}
