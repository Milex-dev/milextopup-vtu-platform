import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:material_ui/material_ui.dart';

class NotificationsScreen extends StatelessWidget {
  const NotificationsScreen({required this.userId, super.key});

  final String userId;

  Future<void> _markRead(String notificationId) async {
    // Strictly updates only the Firestore Rules-permitted field `readAt`.
    await FirebaseFirestore.instance
        .doc('notifications/$notificationId')
        .update({'readAt': FieldValue.serverTimestamp()});
  }

  @override
  Widget build(BuildContext context) {
    // Matches deployed composite index: notifications (userId ASC, createdAt DESC).
    final query = FirebaseFirestore.instance
        .collection('notifications')
        .where('userId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(40);

    return StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
      stream: query.snapshots(),
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text('Could not load notifications right now.'),
            ),
          );
        }
        if (snapshot.connectionState == ConnectionState.waiting &&
            !snapshot.hasData) {
          return const Center(child: CircularProgressIndicator());
        }

        final docs = snapshot.data?.docs ?? [];
        if (docs.isEmpty) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text(
                'No notifications yet.',
                style: TextStyle(color: Color(0xFF64748B)),
              ),
            ),
          );
        }

        return ListView.separated(
          padding: const EdgeInsets.all(16),
          itemCount: docs.length,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (context, index) {
            final doc = docs[index];
            final data = doc.data();
            final isUnread = data['readAt'] == null;

            return Card(
              color: isUnread ? const Color(0xFFF0FDF4) : null,
              child: ListTile(
                leading: Icon(
                  isUnread
                      ? Icons.notifications_active_outlined
                      : Icons.notifications_none_outlined,
                  color: isUnread
                      ? const Color(0xFF10B981)
                      : const Color(0xFF64748B),
                ),
                title: Text(
                  '${data['title'] ?? 'Update'}',
                  style: TextStyle(
                    fontWeight: isUnread ? FontWeight.w800 : FontWeight.w600,
                  ),
                ),
                subtitle: Text('${data['body'] ?? ''}'),
                trailing: isUnread
                    ? TextButton(
                        onPressed: () => _markRead(doc.id),
                        child: const Text('Mark read'),
                      )
                    : null,
              ),
            );
          },
        );
      },
    );
  }
}
