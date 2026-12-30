import type { Transaction } from 'kysely';
import { insertCompany } from '../identity/companies.js';
import type { DB } from '../platform/database/schema.js';

export const EQUIPMENT_TYPES = [
  { name: 'Máy chiếu', code: 'MC' },
  { name: 'Màn hình TV', code: 'TV' },
  { name: 'Loa hội nghị', code: 'LO' },
  { name: 'Webcam', code: 'WC' },
  { name: 'Bảng trắng', code: 'BT' },
];

export const HOUSE_RULES = [
  'Đặt phòng vừa số người, không giữ phòng dự phòng.',
  'Quét mã nhận phòng khi đến. Quá 15 phút không ai nhận, phòng tự trống.',
  'Kết thúc đúng giờ. Xong sớm thì trả phòng.',
  'Không cần phòng nữa thì hủy sớm.',
  'Lấy đúng thiết bị có mã ghi trong cuộc họp, dùng xong trả về chỗ cũ.',
  'Tắt thiết bị, lau bảng, mang rác ra khi rời phòng.',
  'Thiết bị hỏng thì báo quản trị viên, không tự sửa.',
].join('\n');

/**
 * The only way a company is made, so that each one starts with kinds of equipment and house rules.
 * Takes a transaction of the platform account.
 */
export async function createCompany(
  trx: Transaction<DB>,
  company: Parameters<typeof insertCompany>[1],
): Promise<{ id: string; ownerId: string }> {
  const created = await insertCompany(trx, company);
  await trx.insertInto('equipment_types').values(EQUIPMENT_TYPES).execute();
  await trx.insertInto('house_rules').values({ content: HOUSE_RULES }).execute();
  return created;
}
