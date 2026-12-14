"""
Database Setup Script
Creates database and initializes schema
"""

import sys
from pathlib import Path

# Add src to path
sys.path.insert(0, str(Path(__file__).parent.parent))

import psycopg2
from psycopg2 import sql

from src.utils.config import load_config
from src.utils.logger import setup_logger

logger = setup_logger("db_setup")


def create_database(config_path: str = "config/config.yaml"):
    """Create database if it doesn't exist"""

    config = load_config(config_path)

    db_config = config["database"]
    db_name = db_config["database"]

    # Connect to default postgres database to create our database
    try:
        conn = psycopg2.connect(
            host=db_config["host"],
            port=db_config["port"],
            database="postgres",  # Connect to default database
            user=db_config["user"],
            password=db_config["password"],
        )
        conn.autocommit = True

        with conn.cursor() as cur:
            # Check if database exists
            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (db_name,))

            if cur.fetchone():
                logger.info(f"Database '{db_name}' already exists")
            else:
                # Create database
                cur.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(db_name)))
                logger.info(f"✅ Created database '{db_name}'")

        conn.close()

    except Exception as e:
        logger.error(f"❌ Error creating database: {e}")
        sys.exit(1)


def initialize_schema(config_path: str = "config/config.yaml"):
    """Initialize database schema from SQL file"""

    config = load_config(config_path)

    db_config = config["database"]

    # Read schema SQL file
    schema_path = Path("database/schema.sql")
    if not schema_path.exists():
        logger.error(f"❌ Schema file not found: {schema_path}")
        sys.exit(1)

    with open(schema_path) as f:
        schema_sql = f.read()

    # Execute schema SQL
    try:
        conn = psycopg2.connect(
            host=db_config["host"],
            port=db_config["port"],
            database=db_config["database"],
            user=db_config["user"],
            password=db_config["password"],
        )

        with conn.cursor() as cur:
            cur.execute(schema_sql)

        conn.commit()
        conn.close()

        logger.info("✅ Schema initialized successfully")
        logger.info("Tables created:")
        logger.info("  - market_data")
        logger.info("  - option_chain")
        logger.info("  - fii_dii_data")
        logger.info("  - india_vix")
        logger.info("  - calculated_metrics")
        logger.info("  - trades")
        logger.info("  - signals")
        logger.info("  - signal_archive")

    except Exception as e:
        logger.error(f"❌ Error initializing schema: {e}")
        sys.exit(1)


def verify_setup():
    """Verify database setup by checking tables"""

    try:
        from src.database.db_manager import get_db_manager

        db = get_db_manager()

        # Check table counts
        query = """
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
            ORDER BY table_name
        """

        tables = db.execute_query(query, fetch=True)

        logger.info("\n✅ Database setup verified!")
        logger.info(f"Found {len(tables)} tables:")
        for table in tables:
            logger.info(f"  - {table['table_name']}")

        return True

    except Exception as e:
        logger.error(f"❌ Verification failed: {e}")
        return False


if __name__ == "__main__":
    logger.info("=" * 60)
    logger.info("PostgreSQL Database Setup for Options Trading Algorithm")
    logger.info("=" * 60)

    # Step 1: Create database
    logger.info("\nStep 1: Creating database...")
    create_database()

    # Step 2: Initialize schema
    logger.info("\nStep 2: Initializing schema...")
    initialize_schema()

    # Step 3: Verify setup
    logger.info("\nStep 3: Verifying setup...")
    if verify_setup():
        logger.info("\n✅ Database setup complete! Ready for Phase 1 data collection.")
    else:
        logger.error("\n❌ Setup verification failed. Please check errors above.")
        sys.exit(1)
