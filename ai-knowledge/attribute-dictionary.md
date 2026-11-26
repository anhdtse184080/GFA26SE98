# Từ điển thuộc tính sản phẩm (RAG)

File này được backend đọc lúc khởi động (`AiKnowledgeService`) để gán **nhóm thuộc tính chuẩn** cho từng sản phẩm / phong cách
khi index kho tri thức (`knowledge_chunks.metadata`). Trợ lý AI lọc theo các nhóm này **trước** khi xếp hạng BM25 + vector,
nên hai sản phẩm chỉ khác màu hay chất liệu không lẫn vào nhau.

Quy tắc sửa file:

- Chỉ sửa nội dung trong các bảng. Không đổi tên các mục `##`, không đổi tiêu đề cột. Chữ ngoài bảng là ghi chú, bị bỏ qua.
- Cột **Mã** phải là một mã có sẵn trong code (`COLOR_FAMILIES`, `MATERIAL_FAMILIES`, `ROOM_TYPES`, mã danh mục sản phẩm).
  Muốn thêm nhóm mới phải sửa code.
- Từ đồng nghĩa cách nhau bằng dấu phẩy, viết **có dấu** tiếng Việt (so khớp nguyên từ, không phân biệt hoa thường).
  Một từ chỉ được thuộc một nhóm. Không dùng chữ "xanh" đứng riêng (không rõ xanh dương hay xanh lá): mã màu hex sẽ quyết định.
- File sai định dạng → backend ghi log lỗi (kèm số dòng) và **không gán thuộc tính** (tìm kiếm vẫn chạy như chưa có từ điển).
- Sửa xong: khởi động lại backend rồi chạy `npm run ai:index` (chỉ các chunk bị ảnh hưởng được index lại).

Cách gán:

- **Màu**: so `color_name` với từ đồng nghĩa; không khớp thì suy từ `color_code` (#RRGGBB).
- **Chất liệu**: so cột `material`; trống thì so phần mô tả sản phẩm.
- **Phòng**: theo danh mục sản phẩm (bảng `CATEGORY_ROOM_TYPES`).
- **Cỡ**: theo kích thước của sản phẩm so với ngưỡng của danh mục (bảng `SIZE_THRESHOLDS`). Nhỏ hơn "Nhỏ dưới" → cỡ nhỏ,
  lớn hơn "Lớn trên" → cỡ lớn, còn lại → cỡ vừa. Danh mục không có trong bảng → không gán cỡ.

## COLOR_FAMILIES

| Mã | Nhãn | Từ đồng nghĩa |
|---|---|---|
| WHITE | trắng | trắng, trắng sữa, trắng ngà, trắng kem, ngà, white, ivory |
| BLACK | đen | đen, đen nhám, đen bóng, black |
| GRAY | xám | xám, ghi, xám tro, xám khói, bạc, grey, gray, silver |
| BEIGE | be | be, kem, màu kem, cát, màu cát, sồi tự nhiên, màu gỗ sáng, gỗ sáng, beige, cream, sand |
| BROWN | nâu | nâu, nâu gỗ, nâu đất, nâu sẫm, nâu trầm, cà phê, óc chó, walnut, brown, chocolate |
| BLUE | xanh dương | xanh dương, xanh biển, xanh navy, xanh than, xanh da trời, xanh coban, navy, blue |
| GREEN | xanh lá | xanh lá, xanh lá cây, xanh rêu, xanh lục, xanh olive, xanh ngọc, olive, green, sage |
| RED | đỏ | đỏ, đỏ đô, đỏ rượu, đỏ gạch, đỏ tươi, red, burgundy |
| YELLOW | vàng | vàng, vàng nghệ, vàng mù tạt, vàng đồng, vàng gold, mustard, yellow, gold |
| ORANGE | cam | cam, cam đất, cam cháy, terracotta, orange |
| PINK | hồng | hồng, hồng phấn, hồng đất, hồng pastel, pink, blush |
| PURPLE | tím | tím, tím than, tím pastel, purple, lavender |

## MATERIAL_FAMILIES

| Mã | Nhãn | Từ đồng nghĩa |
|---|---|---|
| WOOD | gỗ | gỗ, gỗ tự nhiên, gỗ công nghiệp, gỗ sồi, sồi, gỗ óc chó, gỗ tần bì, tần bì, gỗ cao su, gỗ thông, gỗ teak, gỗ keo, gỗ xoan, mdf, mfc, hdf, plywood, veneer, oak, ash, teak |
| METAL | kim loại | kim loại, sắt, thép, thép sơn tĩnh điện, inox, nhôm, đồng thau, đồng mạ, metal, steel, aluminium, brass |
| FABRIC | vải | vải, vải bố, vải nỉ, nỉ, nhung, vải nhung, vải lanh, lanh, linen, cotton, polyester, canvas, bouclé, boucle, vải boucle |
| LEATHER | da | da, da thật, da bò, da công nghiệp, simili, da pu, leather |
| GLASS | kính | kính, kính cường lực, thủy tinh, glass |
| STONE | đá | đá, đá tự nhiên, đá marble, marble, granite, đá nhân tạo, đá thạch anh, terrazzo, sintered stone |
| PLASTIC | nhựa | nhựa, nhựa pp, nhựa abs, acrylic, composite, plastic |
| RATTAN | mây tre | mây, mây tre, mây đan, tre, cói, lục bình, rattan, bamboo |
| CERAMIC | gốm sứ | gốm, sứ, gốm sứ, men sứ, ceramic, porcelain |

## ROOM_TYPES

| Mã | Nhãn |
|---|---|
| LIVING_ROOM | phòng khách |
| BEDROOM | phòng ngủ |
| KITCHEN | bếp |
| DINING_ROOM | phòng ăn |
| BATHROOM | phòng tắm |
| WORKING_ROOM | phòng làm việc |
| BALCONY | ban công |
| OTHER | khác |

## CATEGORY_ROOM_TYPES

| Danh mục | Phòng |
|---|---|
| SOFA | LIVING_ROOM |
| ARMCHAIR | LIVING_ROOM, BEDROOM, WORKING_ROOM |
| COFFEE_TABLE | LIVING_ROOM |
| TV_CONSOLE | LIVING_ROOM, BEDROOM |
| BED | BEDROOM |
| NIGHTSTAND | BEDROOM |
| WARDROBE | BEDROOM |
| DRAWER | BEDROOM, LIVING_ROOM, WORKING_ROOM |
| DESK | WORKING_ROOM, BEDROOM |
| DINING_TABLE | DINING_ROOM, KITCHEN |
| DINING_CHAIR | DINING_ROOM, KITCHEN |
| KITCHEN_BASE | KITCHEN |
| KITCHEN_WALL | KITCHEN |
| KITCHEN_COUNTER | KITCHEN |
| DOWNLIGHT | LIVING_ROOM, BEDROOM, KITCHEN, DINING_ROOM, BATHROOM, WORKING_ROOM |
| PENDANT_LIGHT | LIVING_ROOM, DINING_ROOM, KITCHEN, BEDROOM |
| WALL_LIGHT | LIVING_ROOM, BEDROOM, BATHROOM, BALCONY |
| PICTURE | LIVING_ROOM, BEDROOM, DINING_ROOM, WORKING_ROOM |
| PLANT | LIVING_ROOM, BALCONY, WORKING_ROOM, BEDROOM |
| BASIN | BATHROOM |
| SHOWER | BATHROOM |
| TOILET | BATHROOM |
| TV | LIVING_ROOM, BEDROOM |

## SIZE_THRESHOLDS

Kích thước: `WIDTH` (rộng), `DEPTH` (sâu), `HEIGHT` (cao), đơn vị mm.

| Danh mục | Kích thước | Nhỏ dưới (mm) | Lớn trên (mm) |
|---|---|---|---|
| SOFA | WIDTH | 1800 | 2400 |
| ARMCHAIR | WIDTH | 700 | 950 |
| COFFEE_TABLE | WIDTH | 800 | 1200 |
| TV_CONSOLE | WIDTH | 1400 | 2000 |
| BED | WIDTH | 1400 | 1700 |
| NIGHTSTAND | WIDTH | 450 | 600 |
| WARDROBE | WIDTH | 1200 | 2000 |
| DRAWER | WIDTH | 800 | 1200 |
| DESK | WIDTH | 1000 | 1400 |
| DINING_TABLE | WIDTH | 1200 | 1800 |
| KITCHEN_COUNTER | WIDTH | 1500 | 2400 |
| PICTURE | WIDTH | 600 | 1200 |
| PLANT | HEIGHT | 600 | 1400 |
