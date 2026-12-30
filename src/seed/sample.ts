import type { Role } from '../platform/http/access.js';

// Every name is made up, and the reserved .test domain cannot receive email.

interface Person {
  email: string;
  fullName: string;
  roles: readonly Role[];
  status: 'ACTIVE' | 'LOCKED' | 'PENDING' | 'INACTIVE';
}

const PEOPLE: readonly [Person, ...Person[]] = [
  { email: 'admin@meetdibs.test', fullName: 'Quản Trị Mẫu', roles: ['ADMIN'], status: 'ACTIVE' },
  {
    email: 'nv01@meetdibs.test',
    fullName: 'Nguyễn Minh Anh',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  {
    email: 'nv02@meetdibs.test',
    fullName: 'Trần Quốc Bảo',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  { email: 'nv03@meetdibs.test', fullName: 'Lê Thu Cúc', roles: ['ORGANIZER'], status: 'ACTIVE' },
  {
    email: 'nv04@meetdibs.test',
    fullName: 'Phạm Hải Đăng',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  {
    email: 'nv05@meetdibs.test',
    fullName: 'Hoàng Gia Hân',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  { email: 'nv06@meetdibs.test', fullName: 'Vũ Đức Huy', roles: ['ORGANIZER'], status: 'ACTIVE' },
  {
    email: 'nv07@meetdibs.test',
    fullName: 'Đặng Khánh Linh',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  {
    email: 'nv08@meetdibs.test',
    fullName: 'Bùi Thanh Long',
    roles: ['ORGANIZER'],
    status: 'ACTIVE',
  },
  { email: 'nv09@meetdibs.test', fullName: 'Đỗ Ngọc Mai', roles: ['ORGANIZER'], status: 'ACTIVE' },
  { email: 'nv10@meetdibs.test', fullName: 'Hồ Nhật Nam', roles: ['ORGANIZER'], status: 'ACTIVE' },
  {
    email: 'nv11@meetdibs.test',
    fullName: 'Ngô Bảo Ngọc',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv12@meetdibs.test',
    fullName: 'Dương Tuấn Phong',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv13@meetdibs.test',
    fullName: 'Lý Hồng Phúc',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv14@meetdibs.test',
    fullName: 'Đinh Hoài Phương',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv15@meetdibs.test',
    fullName: 'Mai Anh Quân',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv16@meetdibs.test',
    fullName: 'Tạ Diễm Quỳnh',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv17@meetdibs.test',
    fullName: 'Trịnh Hải Sơn',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv18@meetdibs.test',
    fullName: 'Phan Thanh Tâm',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv19@meetdibs.test',
    fullName: 'Lương Đình Thắng',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv20@meetdibs.test',
    fullName: 'Cao Phương Thảo',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv21@meetdibs.test',
    fullName: 'Võ Minh Thư',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv22@meetdibs.test',
    fullName: 'Huỳnh Trung Tín',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv23@meetdibs.test',
    fullName: 'Châu Bích Trâm',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv24@meetdibs.test',
    fullName: 'Tô Quang Trung',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv25@meetdibs.test',
    fullName: 'Kiều Anh Tú',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv26@meetdibs.test',
    fullName: 'Quách Tường Vân',
    roles: ['PARTICIPANT'],
    status: 'ACTIVE',
  },
  {
    email: 'nv27@meetdibs.test',
    fullName: 'La Quốc Việt',
    roles: ['PARTICIPANT'],
    status: 'LOCKED',
  },
  {
    email: 'nv28@meetdibs.test',
    fullName: 'Thái Hà Vy',
    roles: ['PARTICIPANT'],
    status: 'PENDING',
  },
  {
    email: 'nv29@meetdibs.test',
    fullName: 'Tăng Hải Yến',
    roles: ['PARTICIPANT'],
    status: 'INACTIVE',
  },
];

const DEPARTMENTS = ['Kỹ thuật', 'Kinh doanh', 'Nhân sự', 'Tài chính', 'Vận hành'];

const ROOMS = [
  { name: 'Hoa Sen', location: 'Tầng 2', capacity: 6, status: 'ACTIVE' },
  { name: 'Hoa Mai', location: 'Tầng 2', capacity: 8, status: 'ACTIVE' },
  { name: 'Hoa Đào', location: 'Tầng 2', capacity: 4, status: 'ACTIVE' },
  { name: 'Hoa Cúc', location: 'Tầng 3', capacity: 10, status: 'ACTIVE' },
  { name: 'Hoa Lan', location: 'Tầng 3', capacity: 6, status: 'ACTIVE' },
  { name: 'Hoa Hồng', location: 'Tầng 3', capacity: 12, status: 'ACTIVE' },
  { name: 'Tre Xanh', location: 'Tầng 4', capacity: 8, status: 'ACTIVE' },
  { name: 'Trúc Vàng', location: 'Tầng 4', capacity: 4, status: 'ACTIVE' },
  { name: 'Bạch Đàn', location: 'Tầng 4', capacity: 16, status: 'ACTIVE' },
  { name: 'Hội Trường Nhỏ', location: 'Tầng 5', capacity: 30, status: 'ACTIVE' },
  { name: 'Hội Trường Lớn', location: 'Tầng 5', capacity: 60, status: 'ACTIVE' },
  { name: 'Phượng Vỹ', location: 'Tầng 3', capacity: 8, status: 'MAINTENANCE' },
];

const FIXED_EQUIPMENT = [
  { type: 'Màn hình TV', room: 'Hoa Sen' },
  { type: 'Màn hình TV', room: 'Hoa Mai' },
  { type: 'Màn hình TV', room: 'Hoa Đào' },
  { type: 'Máy chiếu', room: 'Hoa Cúc' },
  { type: 'Màn hình TV', room: 'Hoa Lan' },
  { type: 'Máy chiếu', room: 'Hoa Hồng' },
  { type: 'Màn hình TV', room: 'Tre Xanh' },
  { type: 'Màn hình TV', room: 'Trúc Vàng' },
  { type: 'Máy chiếu', room: 'Bạch Đàn' },
  { type: 'Máy chiếu', room: 'Hội Trường Nhỏ' },
  { type: 'Máy chiếu', room: 'Hội Trường Lớn' },
  { type: 'Màn hình TV', room: 'Phượng Vỹ' },
];

const MOBILE_EQUIPMENT = [
  'Máy chiếu',
  'Máy chiếu',
  'Máy chiếu',
  'Loa hội nghị',
  'Loa hội nghị',
  'Loa hội nghị',
  'Loa hội nghị',
  'Webcam',
  'Webcam',
  'Webcam',
  'Bảng trắng',
  'Bảng trắng',
];

/** Loa hội nghị and Bảng trắng stay without one, to see how that looks. */
export const GUIDES = {
  'Máy chiếu':
    'Cắm dây HDMI vào máy tính rồi bật máy chiếu.\nChọn nguồn HDMI trên điều khiển.\nDùng xong thì tắt, chờ quạt dừng hẳn mới rút điện.',
  'Màn hình TV': 'Bật bằng điều khiển ở cạnh màn hình.\nCắm dây HDMI rồi chọn đúng cổng.',
  Webcam: 'Cắm dây USB vào máy tính.\nChọn webcam trong phần cài đặt của ứng dụng họp.',
};

export const TITLES = [
  'Họp đầu tuần',
  'Rà soát tiến độ',
  'Phỏng vấn ứng viên',
  'Trao đổi với khách hàng',
  'Lập kế hoạch Sprint',
  'Đào tạo nội bộ',
  'Họp ngân sách',
  'Tổng kết dự án',
  'Thảo luận thiết kế',
  'Trao đổi một-một',
];

interface SampleCompany {
  name: string;
  /** The first one owns the company. */
  people: readonly [Person, ...Person[]];
  departments: string[];
  rooms: { name: string; location: string; capacity: number; status: string }[];
  fixedEquipment: { type: string; room: string }[];
  mobileEquipment: string[];
}

/** Nobody but Trần Quốc Bảo works in both, and both have a room called Hoa Sen and Hoa Mai. */
export const COMPANIES: readonly [SampleCompany, SampleCompany] = [
  {
    name: 'Sao Mai',
    people: PEOPLE,
    departments: DEPARTMENTS,
    rooms: ROOMS,
    fixedEquipment: FIXED_EQUIPMENT,
    mobileEquipment: MOBILE_EQUIPMENT,
  },
  {
    name: 'Bến Xanh',
    people: [
      {
        email: 'admin@benxanh.test',
        fullName: 'Quản Trị Bến Xanh',
        roles: ['ADMIN'],
        status: 'ACTIVE',
      },
      {
        email: 'nv02@meetdibs.test',
        fullName: 'Trần Quốc Bảo',
        roles: ['PARTICIPANT'],
        status: 'ACTIVE',
      },
      {
        email: 'nv01@benxanh.test',
        fullName: 'Phùng Thanh Hà',
        roles: ['ORGANIZER'],
        status: 'ACTIVE',
      },
      {
        email: 'nv02@benxanh.test',
        fullName: 'Lâm Đức Khôi',
        roles: ['ORGANIZER'],
        status: 'ACTIVE',
      },
      {
        email: 'nv03@benxanh.test',
        fullName: 'Nghiêm Thu Lan',
        roles: ['PARTICIPANT'],
        status: 'ACTIVE',
      },
    ],
    departments: ['Kỹ thuật', 'Kinh doanh'],
    rooms: [
      { name: 'Hoa Sen', location: 'Tầng 1', capacity: 5, status: 'ACTIVE' },
      { name: 'Hoa Mai', location: 'Tầng 1', capacity: 10, status: 'ACTIVE' },
      { name: 'Sóng Biển', location: 'Tầng 1', capacity: 8, status: 'ACTIVE' },
      { name: 'Hải Đăng', location: 'Tầng 2', capacity: 12, status: 'ACTIVE' },
      { name: 'Cánh Buồm', location: 'Tầng 2', capacity: 4, status: 'ACTIVE' },
    ],
    fixedEquipment: [
      { type: 'Màn hình TV', room: 'Hoa Sen' },
      { type: 'Máy chiếu', room: 'Hải Đăng' },
    ],
    mobileEquipment: ['Webcam', 'Webcam', 'Máy chiếu', 'Loa hội nghị', 'Bảng trắng'],
  },
];
