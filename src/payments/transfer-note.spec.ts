import { compactText, randomTransferNote } from './transfer-note';

describe('transfer note', () => {
  it('is three lowercase unaccented words and "chuyen khoan"', () => {
    for (let i = 0; i < 50; i++) {
      expect(randomTransferNote()).toMatch(
        /^[a-z]+ [a-z]+ [a-z]+ chuyen khoan$/,
      );
    }
  });

  it('compares alike whatever the bank did to case, accents and spaces', () => {
    const key = compactText('ngo van toan chuyen khoan');
    for (const content of [
      'NGO VAN TOAN CHUYEN KHOAN',
      'Ngô Văn Toàn chuyển khoản',
      'MBVCB.1234.ngovantoanchuyenkhoan.CT tu 0123',
      'Đỗ ngo-van-toan chuyen khoan',
    ]) {
      expect(compactText(content)).toContain(key);
    }
    expect(compactText('ngo van toa chuyen khoan')).not.toContain(key);
  });
});
